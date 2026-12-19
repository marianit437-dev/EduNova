# EduNova — Etapa 1
Publicare: vezi DEPLOY.md (Docker + Caddy, HTTPS automat). Rulare locală: `node server.js` (Node ≥ 22.13, fără dependențe) → http://localhost:3000
Variabile: PORT, DB_FILE, ANTHROPIC_API_KEY (AI real), AI_MODEL, DEMO_PASSWORD, NODE_ENV=production (cookie Secure).
Arhitectură: server.js (API + migrații + autorizare pe roluri) · public/ (UI mobile-first, light/dark) · SQLite relațional (schema în MIGRATIONS; portabilă în PostgreSQL).
Etape: 1 nucleu (auth, roluri, note, absențe, motivări, audit, AI) ✔ · 2 administrare școli/clase/materii/atribuiri, coduri de activare, recuperare parolă ✔ (e-mail SMTP neconectat) · 3 orar, teme/teste/proiecte, calendar, materiale cu fișiere atașate, anunțuri ✔ · 4 mesagerie Connect cu atașamente, notificări, cereri ✔ · 5 statistici + pagini legale ✔ (text-model), teste automate (`node test.js`) ✔ · SMTP ✔ (TLS 465) · atașamente ✔ (max. 3 MB, listă albă de tipuri) · rămâne: PostgreSQL, scanare antivirus.
