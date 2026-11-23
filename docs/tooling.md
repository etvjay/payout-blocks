# Tooling

Versions used from Task 1 onward. Testnet only.

| Tool | Version | Note |
| --- | --- | --- |
| rustc, cargo | 1.98.0 | target wasm32-unknown-unknown installed |
| cargo-concordium | 5.0.0 | `cargo install --locked cargo-concordium`, about 15 minutes on 2 CPUs |
| concordium-std | 11.0.0 | contract dependency; crates.io lists rust-version 1.85 |
| Node.js | 24.21.0 | `node:sqlite` is built in, so no native build |
| npm | 11.19.0 | |
| @concordium/web-sdk | 12.0.3 | pinned exact; `@concordium/node-sdk` 9.5.3 is not used (missing library files) |

Chain id `ccd:4221332d34e1694168c2a0c0b3fd0f27`. gRPC `grpc.testnet.concordium.com:20000`.
