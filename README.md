# Chica (Tontonan) · IINA Plugin

Plugin resmi IINA (macOS) yang terhubung ke API **`tontonan.invitee.app`** (`tontonan-web`).

## Fitur (1:1 `tontonan-web`)
- **Device Code Pairing:** Masuk lewat `/auth/device/start` & `/auth/device/poll` (kode 6 huruf seperti TV) dengan `Authorization: Bearer`.
- **Rich Media UI:** Banner Featured, Continue Watching (progress bar & resume otomatis), Homepage Carousels, Top Film & Serial TV, serta Detail Drawer dengan Backdrop, TMDB ClearLogo, Rating, Sinopsis, Pemeran, Season & Episode.
- **Jelajah & Cari:** Filter Film/Serial, Genre, Pagination, dan Pencarian.
- **Watchlist Akun:** Sinkron dengan `/me/watchlist` & riwayat putar `/me/play`.
- **Player Tools (`mpv`):**
  - Otomatis menyisipkan `Authorization: Bearer` ke `mpv` (`http-header-fields`) & mendukung **Premium $\rightarrow$ Free fallback**.
  - Muat subtitle VTT otomatis (`/api/sub/...`) + **Cari Subtitle Online** (`/subs/search`).
  - Pengatur kualitas video, audio track, subtitle track, subtitle delay (`-0.5s`/`+0.5s`), kecepatan putar, serta Next/Prev & Auto-next episode.

## Cara Install di IINA (macOS)
1. Jalankan `./scripts/package.sh` untuk menghasilkan `dist/tontonan.iinaplgz` (butuh `zip`).
2. Buka IINA $\rightarrow$ **Preferences $\rightarrow$ Plugins** $\rightarrow$ klik **Install from a local package** dan pilih `dist/tontonan.iinaplgz` (atau klik dua kali file `.iinaplgz`).
3. Untuk membuka katalog kapan saja (tanpa memutar video dulu): menu **Plugins $\rightarrow$ Buka Chica (Tontonan)**.
4. Saat video diputar, buka tab **Tontonan** di Sidebar IINA.
