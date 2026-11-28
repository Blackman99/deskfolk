//! Server-direction RFB handshake gate for `real-bot-rtc`.
//!
//! Mirrors `apps/daemon/src/remote/rfb-sniff.ts`: watches the server->client stream from
//! `screensharingd` (plus the client's 1-byte security choice) and only flips `authenticated`
//! once `ServerInit` arrives after a valid security result. Unknown security types or refused
//! logins permanently fail the gate so the `video` data channel can never bypass Mac sign-in.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Version,
    Types,
    Auth,
    Result,
    Init,
    Authenticated,
    Failed,
}

pub struct RfbGate {
    stage: Stage,
    server: Vec<u8>,
    client_bytes: usize,
    chosen: Option<u8>,
}

impl RfbGate {
    pub fn new() -> Self {
        Self {
            stage: Stage::Version,
            server: Vec::new(),
            client_bytes: 0,
            chosen: None,
        }
    }

    pub fn is_authenticated(&self) -> bool {
        self.stage == Stage::Authenticated
    }

    /// Observes client->server bytes: only the 13th byte (security choice after the 12-byte version) matters.
    pub fn from_client(&mut self, bytes: &[u8]) {
        if self.chosen.is_some() || matches!(self.stage, Stage::Authenticated | Stage::Failed) {
            return;
        }
        for &b in bytes {
            self.client_bytes += 1;
            if self.client_bytes == 13 {
                self.chosen = Some(b);
                self.advance();
                break;
            }
        }
    }

    /// Observes server->client bytes from `screensharingd`.
    pub fn from_server(&mut self, bytes: &[u8]) {
        if matches!(self.stage, Stage::Authenticated | Stage::Failed) {
            return;
        }
        self.server.extend_from_slice(bytes);
        if self.server.len() > 256 * 1024 {
            self.stage = Stage::Failed;
            self.server.clear();
            return;
        }
        self.advance();
    }

    fn take(&mut self, n: usize) -> bool {
        if self.server.len() < n {
            return false;
        }
        self.server.drain(..n);
        true
    }

    fn advance(&mut self) {
        loop {
            match self.stage {
                Stage::Version => {
                    if self.server.len() < 12 {
                        return;
                    }
                    if !self.server.starts_with(b"RFB 003.") || self.server[11] != b'\n' {
                        self.stage = Stage::Failed;
                        self.server.clear();
                        return;
                    }
                    self.server.drain(..12);
                    self.stage = Stage::Types;
                }
                Stage::Types => {
                    let Some(&count) = self.server.first() else {
                        return;
                    };
                    if count == 0 {
                        self.stage = Stage::Failed;
                        self.server.clear();
                        return;
                    }
                    if !self.take(1 + count as usize) {
                        return;
                    }
                    self.stage = Stage::Auth;
                }
                Stage::Auth => {
                    let Some(chosen) = self.chosen else {
                        return;
                    };
                    match chosen {
                        1 => self.stage = Stage::Result,
                        2 => {
                            if !self.take(16) {
                                return;
                            }
                            self.stage = Stage::Result;
                        }
                        30 => {
                            if self.server.len() < 4 {
                                return;
                            }
                            let key_len =
                                u16::from_be_bytes([self.server[2], self.server[3]]) as usize;
                            if key_len == 0 || key_len > 512 {
                                self.stage = Stage::Failed;
                                self.server.clear();
                                return;
                            }
                            if !self.take(4 + 2 * key_len) {
                                return;
                            }
                            self.stage = Stage::Result;
                        }
                        _ => {
                            self.stage = Stage::Failed;
                            self.server.clear();
                            return;
                        }
                    }
                }
                Stage::Result => {
                    if self.server.len() < 4 {
                        return;
                    }
                    let status = u32::from_be_bytes([
                        self.server[0],
                        self.server[1],
                        self.server[2],
                        self.server[3],
                    ]);
                    if status != 0 {
                        self.stage = Stage::Failed;
                        self.server.clear();
                        return;
                    }
                    self.server.drain(..4);
                    self.stage = Stage::Init;
                }
                Stage::Init => {
                    if self.server.len() < 24 {
                        return;
                    }
                    let name_len = u32::from_be_bytes([
                        self.server[20],
                        self.server[21],
                        self.server[22],
                        self.server[23],
                    ]) as usize;
                    if name_len > 64 * 1024 {
                        self.stage = Stage::Failed;
                        self.server.clear();
                        return;
                    }
                    if !self.take(24 + name_len) {
                        return;
                    }
                    self.stage = Stage::Authenticated;
                    self.server.clear();
                    return;
                }
                Stage::Authenticated | Stage::Failed => return,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unlocks_only_after_ard_server_init() {
        let mut gate = RfbGate::new();
        gate.from_server(b"RFB 003.889\n");
        gate.from_client(b"RFB 003.008\n");
        gate.from_server(&[1, 30]);
        gate.from_client(&[30]);
        // ARD challenge: gen=2, key_len=8, 16 bytes prime+pub
        let mut ard = vec![0, 2, 0, 8];
        ard.extend([1u8; 16]);
        gate.from_server(&ard);
        assert!(!gate.is_authenticated());
        // SecurityResult OK
        gate.from_server(&[0, 0, 0, 0]);
        assert!(!gate.is_authenticated());
        // ServerInit: 24 bytes header + 3 bytes name
        let mut init = vec![0u8; 24];
        init[23] = 3;
        init.extend_from_slice(b"Mac");
        gate.from_server(&init);
        assert!(gate.is_authenticated());
    }

    #[test]
    fn refused_login_or_unknown_scheme_never_unlocks() {
        let mut refused = RfbGate::new();
        refused.from_server(b"RFB 003.889\n");
        refused.from_client(b"RFB 003.008\n\x01");
        refused.from_server(&[1, 1, 0, 0, 0, 1]);
        assert!(!refused.is_authenticated());

        let mut unknown = RfbGate::new();
        unknown.from_server(b"RFB 003.889\n");
        unknown.from_client(b"RFB 003.008\n\x21");
        unknown.from_server(&[1, 33, 0, 0, 0, 0]);
        assert!(!unknown.is_authenticated());
    }
}
