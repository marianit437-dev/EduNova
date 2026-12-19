# Publicare EduNova pe www.edu.nova.ro
1. Server (VPS) în UE cu Docker și Docker Compose; porturile 80 și 443 deschise.
2. La furnizorul DNS al domeniului: înregistrări A (și AAAA, dacă ai IPv6) pentru `www.edu.nova.ro` și `edu.nova.ro` către IP-ul serverului.
3. Copiază folderul pe server, apoi: `cp .env.example .env`, editează `.env` (admin + parolă lungă), `docker compose up -d --build`.
4. Caddy obține automat certificatul HTTPS. Deschide https://www.edu.nova.ro și intră cu ADMIN_EMAIL / ADMIN_PASSWORD.
5. Din contul de administrator creezi școala și primești codul de activare pentru director.
6. Datele sunt în volumul `data` (`/data/edunova.db`); copiile zilnice sunt în `/data/backups` — copiază-le periodic și în afara serverului.
E-mailuri: completează SMTP_* și BASE_URL în `.env` (doar TLS pe portul 465, nu STARTTLS/587). Gmail limitează la ~500 e-mailuri/zi; pentru o școală reală e preferabil un furnizor tranzacțional (ex. cu SMTP pe 465).
Fișiere atașate: se salvează în `/data/uploads` (același volum `data`) — include-le în copiile de siguranță. Nu există scanare antivirus; pentru producție adaugă una (ex. ClamAV) înainte de a permite încărcări de la utilizatori reali.
Înainte de date reale ale elevilor: revizuire juridică GDPR (operator, acord de prelucrare cu găzduirea, evaluare de impact pentru minori), SMTP pentru e-mailuri, test de securitate extern.
