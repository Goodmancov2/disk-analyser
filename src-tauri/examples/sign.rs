//! Signs a release for scripts/release.sh. The private key is read from standard input
//! and never written out, except by `new`.
//!   sign new                            prints a new private key, then its public key
//!   sign VERSION ZIP NOTES KEY.pub OUT  writes the signed latest.json to OUT

use ed25519_compact::{KeyPair, Seed};
use std::io::Read;

fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    match &a[..] {
        [new] if new == "new" => {
            let seed = Seed::generate();
            println!("{}\n{}", hex(&seed[..]), hex(&KeyPair::from_seed(seed).pk[..]));
        }
        [version, zip, notes, public, out] => {
            let mut s = String::new();
            std::io::stdin().read_to_string(&mut s).expect("the key on standard input");
            let s = s.trim();
            let seed: Vec<u8> = (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).expect("a hex key")).collect();
            let pair = KeyPair::from_seed(Seed::from_slice(&seed).expect("a 32 byte key"));
            let public = std::fs::read_to_string(public).expect("the public key");
            assert_eq!(hex(&pair.pk[..]), public.trim(), "this key doesn't belong to the public key");
            let zip = std::fs::read(zip).expect("the zip");
            let notes = std::fs::read_to_string(notes).expect("the notes");
            let body = serde_json::json!({ "version": version, "size": zip.len(), "blake3": blake3::hash(&zip).to_hex().as_str(), "notes": notes.trim() }).to_string();
            let sig = pair.sk.sign(format!("{}\n{body}", disk_analyser_lib::UPDATE_PURPOSE), None);
            std::fs::write(out, serde_json::json!({ "sig": hex(&sig[..]), "body": body }).to_string()).expect("the signed file");
        }
        _ => panic!("sign new | sign VERSION ZIP NOTES KEY.pub OUT"),
    }
}
