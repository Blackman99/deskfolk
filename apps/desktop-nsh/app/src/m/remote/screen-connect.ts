import { PeerChannel, type ScreenChannel } from "./rfb-channel.ts";

export type ScreenMode = "direct" | "relay";
export type TransportKind = "direct" | "turn" | "relay";

/** What the Mac did for a session that asked for a smooth picture: its display lowered, or why not. */
export type SmoothResult =
  | { applied: true; width: number; height: number; from_width: number; from_height: number }
  | { applied: false; reason: string };

/** The Mac's half of the remote screen, as {@link RemoteApi} offers it. */
export interface ScreenApi {
  readonly screenVideoOffered?: boolean;
  screenStart(options?: { smooth?: boolean }): Promise<{ session_id: string; ice_servers: RTCIceServer[]; direct: boolean; smooth?: SmoothResult }>;
  screenOffer(sessionId: string, sdp: string): Promise<{ sdp: string }>;
  screenTunnel(sessionId: string): Promise<{ tunnel_id: number }>;
  screenVideoTunnel?(sessionId: string): Promise<{ tunnel_id: number }>;
  openScreenTunnel(tunnelId: number): ScreenChannel;
}

export type ScreenConnection = {
  sessionId: string;
  channel: ScreenChannel;
  mode: ScreenMode;
  /** Inspects the live WebRTC ICE candidate pair to distinguish true P2P vs TURN relay. */
  detectTransport?: () => Promise<TransportKind>;
  /** Opens the secondary `video-v1` byte stream after RFB sign-in succeeds (macOS host only). */
  openVideo?: () => Promise<ScreenChannel | null>;
  /** Present when the connection asked for smooth: the Mac's answer, or null from a Mac too old to give one. */
  smooth?: SmoothResult | null;
};

export type ConnectOptions = {
  /** Absent where the browser has no WebRTC: the relay is then the only way. */
  peerConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  /** Candidates gathered by then go in the offer; there is no trickle afterwards. */
  gatherMs?: number;
  /** A direct channel not open by then is given up for the relay. */
  openMs?: number;
  /** Asks the Mac to lower its resolution for as long as this connection lasts. */
  smooth?: boolean;
};

function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(what)), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

function gathered(connection: RTCPeerConnection, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (connection.iceGatheringState === "complete") return resolve();
    const timer = setTimeout(resolve, ms);
    connection.addEventListener("icegatheringstatechange", () => {
      if (connection.iceGatheringState === "complete") { clearTimeout(timer); resolve(); }
    });
  });
}

/** Detects whether an open RTCPeerConnection is flowing directly (host/srflx/prflx) or via TURN relay. */
async function detectPeerTransport(connection: RTCPeerConnection): Promise<TransportKind> {
  if (typeof connection.getStats !== "function") return "direct";
  try {
    const stats = await connection.getStats();
    let activeLocalId: string | undefined;
    let activeRemoteId: string | undefined;
    stats.forEach((report: Record<string, unknown>) => {
      if (report.type === "transport" && typeof report.selectedCandidatePairId === "string") {
        const pair = stats.get(report.selectedCandidatePairId) as Record<string, unknown> | undefined;
        if (pair) {
          activeLocalId = pair.localCandidateId as string | undefined;
          activeRemoteId = pair.remoteCandidateId as string | undefined;
        }
      } else if (
        !activeLocalId &&
        report.type === "candidate-pair" &&
        (report.selected === true || (report.nominated === true && report.state === "succeeded"))
      ) {
        activeLocalId = report.localCandidateId as string | undefined;
        activeRemoteId = report.remoteCandidateId as string | undefined;
      }
    });
    const local = activeLocalId ? (stats.get(activeLocalId) as Record<string, unknown> | undefined) : undefined;
    const remote = activeRemoteId ? (stats.get(activeRemoteId) as Record<string, unknown> | undefined) : undefined;
    if (local?.candidateType === "relay" || remote?.candidateType === "relay") return "turn";
  } catch {
    // Fall back to direct assumption when stats API is unavailable.
  }
  return "direct";
}

/**
 * Straight to the Mac when the two can reach each other (same Wi-Fi, IPv6, or through the STUN/TURN
 * servers the Mac's settings name); otherwise through the relay. The offer travels over the
 * end-to-end encrypted link, so the DTLS fingerprint in it is this paired phone's.
 */
async function direct(
  api: ScreenApi,
  sessionId: string,
  iceServers: RTCIceServer[],
  options: Required<Omit<ConnectOptions, "smooth">>,
): Promise<{ channel: ScreenChannel; connection: RTCPeerConnection }> {
  const connection = options.peerConnection({ iceServers });
  try {
    const channel = connection.createDataChannel("rfb", { ordered: true });
    const opened = new Promise<void>((resolve, reject) => {
      channel.onopen = () => resolve();
      channel.onclose = () => reject(new Error("direct channel closed"));
      connection.addEventListener("connectionstatechange", () => {
        if (connection.connectionState === "failed") reject(new Error("direct connection failed"));
      });
    });
    opened.catch(() => {});
    await connection.setLocalDescription(await connection.createOffer());
    await gathered(connection, options.gatherMs);
    const offer = connection.localDescription!.sdp;
    if (!/^a=candidate:/m.test(offer)) throw new Error("no local candidates");
    const { sdp } = await api.screenOffer(sessionId, offer);
    await connection.setRemoteDescription({ type: "answer", sdp });
    await within(opened, options.openMs, "direct channel did not open");
    return { channel: new PeerChannel(channel, connection, true), connection };
  } catch (error) {
    connection.close();
    throw error;
  }
}

async function openDirectVideo(connection: RTCPeerConnection, openMs = 4000): Promise<ScreenChannel | null> {
  if (connection.connectionState === "failed" || connection.connectionState === "closed") return null;
  try {
    const dc = connection.createDataChannel("video", { ordered: true });
    const opened = new Promise<void>((resolve, reject) => {
      if (dc.readyState === "open") return resolve();
      dc.onopen = () => resolve();
      dc.onclose = () => reject(new Error("video channel closed"));
    });
    opened.catch(() => {});
    await within(opened, openMs, "video channel did not open");
    return new PeerChannel(dc, connection, false);
  } catch {
    return null;
  }
}

export async function connectScreen(api: ScreenApi, options: ConnectOptions = {}): Promise<ScreenConnection> {
  const start = await api.screenStart(options.smooth ? { smooth: true } : undefined);
  const smooth = options.smooth ? { smooth: start.smooth ?? null } : {};
  const factory = options.peerConnection ?? (typeof RTCPeerConnection === "function" ? (config: RTCConfiguration) => new RTCPeerConnection(config) : undefined);
  if (start.direct && factory) {
    // Tighter defaults: gather <= 1.5s and open <= 3.5s so unreachable direct paths fall back to
    // the relay quickly instead of stalling the user for 11 seconds.
    const gatherMs = options.gatherMs ?? 1500;
    const openMs = options.openMs ?? 3500;
    try {
      const { channel, connection } = await direct(api, start.session_id, start.ice_servers, { peerConnection: factory, gatherMs, openMs });
      return {
        sessionId: start.session_id,
        channel,
        mode: "direct",
        detectTransport: () => detectPeerTransport(connection),
        ...(api.screenVideoOffered ? { openVideo: () => openDirectVideo(connection) } : {}),
        ...smooth,
      };
    } catch {
      // Not reachable this way from where the phone is; the relay always is.
    }
  }
  const { tunnel_id } = await api.screenTunnel(start.session_id);
  const openVideo = api.screenVideoOffered && api.screenVideoTunnel
    ? async () => {
        try {
          const { tunnel_id: videoId } = await api.screenVideoTunnel!(start.session_id);
          return api.openScreenTunnel(videoId);
        } catch {
          return null;
        }
      }
    : undefined;
  return {
    sessionId: start.session_id,
    channel: api.openScreenTunnel(tunnel_id),
    mode: "relay",
    detectTransport: async () => "relay",
    ...(openVideo ? { openVideo } : {}),
    ...smooth,
  };
}
