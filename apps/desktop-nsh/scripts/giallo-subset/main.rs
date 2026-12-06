//! Writes giallo's built-in dump cut to the grammars and themes the app ships
//! (`scripts/giallo-subset.ts` builds and runs it against a patched copy of giallo 0.6.0).
//!
//!   giallo-subset <out.zst> <keep,…> <soft,…> <themes,…>

use giallo::{Registry, SubsetOptions};

fn list(arg: &str) -> Vec<&str> {
    arg.split(',').map(str::trim).filter(|s| !s.is_empty()).collect()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, out, keep, soft, themes] = args.as_slice() else {
        eprintln!("usage: giallo-subset <out.zst> <keep,...> <soft,...> <themes,...>");
        std::process::exit(2);
    };
    let (keep, soft, themes) = (list(keep), list(soft), list(themes));
    // No themes named: all of them.
    let options = SubsetOptions { keep: &keep, themes: if themes.is_empty() { None } else { Some(&themes) }, soft: &soft, lean_injectors: false };
    let dump = Registry::dump_subset_with(Registry::builtin_bytes(), &options).expect("cut the dump");
    let registry = Registry::load(&dump).expect("the cut dump loads");
    for name in &keep {
        assert!(registry.contains_grammar(name), "the cut dump lost {name}");
    }
    for theme in &themes {
        assert!(registry.contains_theme(theme), "the cut dump lost theme {theme}");
    }
    let mut names: Vec<String> = registry.get_grammar_names().into_iter().map(|g| g.name.to_owned()).collect();
    names.sort();
    std::fs::write(out, &dump).expect("write the dump");
    println!("{}", names.join(","));
}
