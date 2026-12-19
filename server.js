const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),tls=require('tls'),net=require('net');
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(process.env.DB_FILE||path.join(__dirname,'edunova.db'));
db.exec('PRAGMA foreign_keys=ON');
// ---- Migrații (versionate prin PRAGMA user_version) ----
const MIGRATIONS=[`
CREATE TABLE schools(id INTEGER PRIMARY KEY,name TEXT NOT NULL,is_demo INTEGER DEFAULT 0);
CREATE TABLE users(id INTEGER PRIMARY KEY,school_id INTEGER REFERENCES schools(id),role TEXT NOT NULL CHECK(role IN('elev','parinte','profesor','diriginte','director','admin')),name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,pass_hash TEXT NOT NULL,email_verified INTEGER DEFAULT 0,is_demo INTEGER DEFAULT 0);
CREATE TABLE classes(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL REFERENCES schools(id),name TEXT NOT NULL,year TEXT NOT NULL,homeroom_id INTEGER REFERENCES users(id));
CREATE TABLE subjects(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL REFERENCES schools(id),name TEXT NOT NULL);
CREATE TABLE enrollments(student_id INTEGER REFERENCES users(id),class_id INTEGER REFERENCES classes(id),PRIMARY KEY(student_id,class_id));
CREATE TABLE teaching(teacher_id INTEGER REFERENCES users(id),class_id INTEGER REFERENCES classes(id),subject_id INTEGER REFERENCES subjects(id),PRIMARY KEY(teacher_id,class_id,subject_id));
CREATE TABLE parent_links(parent_id INTEGER REFERENCES users(id),student_id INTEGER REFERENCES users(id),PRIMARY KEY(parent_id,student_id));
CREATE TABLE grades(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL,student_id INTEGER NOT NULL REFERENCES users(id),subject_id INTEGER NOT NULL REFERENCES subjects(id),teacher_id INTEGER NOT NULL REFERENCES users(id),value INTEGER NOT NULL CHECK(value BETWEEN 1 AND 10),note TEXT,date TEXT NOT NULL);
CREATE TABLE absences(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL,student_id INTEGER NOT NULL REFERENCES users(id),subject_id INTEGER REFERENCES subjects(id),date TEXT NOT NULL,excused INTEGER DEFAULT 0,reason TEXT);
CREATE TABLE audit(id INTEGER PRIMARY KEY,school_id INTEGER,user_id INTEGER,action TEXT NOT NULL,detail TEXT,at TEXT NOT NULL);
CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
`,`
CREATE TABLE invites(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),kind TEXT NOT NULL,expires INTEGER NOT NULL);
`,`
CREATE TABLE timetable(class_id INTEGER REFERENCES classes(id),subject_id INTEGER REFERENCES subjects(id),teacher_id INTEGER REFERENCES users(id),weekday INTEGER NOT NULL CHECK(weekday BETWEEN 1 AND 5),slot INTEGER NOT NULL CHECK(slot BETWEEN 1 AND 8),room TEXT,PRIMARY KEY(class_id,weekday,slot));
CREATE TABLE items(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL,class_id INTEGER REFERENCES classes(id),subject_id INTEGER REFERENCES subjects(id),author_id INTEGER NOT NULL REFERENCES users(id),kind TEXT NOT NULL CHECK(kind IN('tema','test','proiect','material','anunt','eveniment')),title TEXT NOT NULL,body TEXT,due TEXT,created TEXT NOT NULL);
`,`
CREATE TABLE conversations(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL,title TEXT,is_group INTEGER DEFAULT 0,created_by INTEGER NOT NULL);
CREATE TABLE conv_members(conv_id INTEGER REFERENCES conversations(id),user_id INTEGER REFERENCES users(id),last_read INTEGER DEFAULT 0,PRIMARY KEY(conv_id,user_id));
CREATE TABLE messages(id INTEGER PRIMARY KEY,conv_id INTEGER NOT NULL REFERENCES conversations(id),sender_id INTEGER NOT NULL REFERENCES users(id),body TEXT NOT NULL,at TEXT NOT NULL);
CREATE TABLE reports(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL,message_id INTEGER NOT NULL REFERENCES messages(id),reporter_id INTEGER NOT NULL,reason TEXT,at TEXT NOT NULL,status TEXT DEFAULT 'nou');
CREATE TABLE notifications(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),text TEXT NOT NULL,at TEXT NOT NULL,seen INTEGER DEFAULT 0);
CREATE TABLE requests(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL,user_id INTEGER NOT NULL REFERENCES users(id),kind TEXT NOT NULL,body TEXT NOT NULL,status TEXT DEFAULT 'în așteptare',answer TEXT,at TEXT NOT NULL);
`,`
CREATE TABLE attachments(id INTEGER PRIMARY KEY,school_id INTEGER NOT NULL,message_id INTEGER REFERENCES messages(id),item_id INTEGER REFERENCES items(id),uploader_id INTEGER NOT NULL,name TEXT NOT NULL,ext TEXT NOT NULL,size INTEGER NOT NULL,file TEXT NOT NULL,at TEXT NOT NULL);
`];
let v=db.prepare('PRAGMA user_version').get().user_version;
for(;v<MIGRATIONS.length;v++){db.exec(MIGRATIONS[v]);db.exec('PRAGMA user_version='+(v+1));}
const one=(s,...a)=>db.prepare(s).get(...a),all=(s,...a)=>db.prepare(s).all(...a),run=(s,...a)=>db.prepare(s).run(...a);
const col=(s,...a)=>all(s,...a).map(r=>r.x),now=()=>new Date().toISOString();
const audit=(u,action,d)=>run('INSERT INTO audit(school_id,user_id,action,detail,at) VALUES(?,?,?,?,?)',u.school_id,u.id,action,JSON.stringify(d),now());
const mkInvite=(uid,kind,h)=>{const t=crypto.randomBytes(16).toString('hex');run('INSERT INTO invites VALUES(?,?,?,?)',sh(t),uid,kind,Date.now()+h*36e5);return t};
// ---- E-mail: client SMTP minimal (TLS implicit, port 465; SMTP_SECURE=0 doar pentru relay local/teste) ----
const BASE=(process.env.BASE_URL||'http://localhost:'+(process.env.PORT||3000)).replace(/\/$/,'');
function sendMail(to,subject,text){const E=process.env;if(!E.SMTP_HOST)return Promise.resolve(false);
 const b=s=>Buffer.from(s).toString('base64'),from=E.SMTP_FROM||E.SMTP_USER,cl=s=>String(s).replace(/[\r\n]+/g,' ');
 const msg=['From: EduNova <'+cl(from)+'>','To: <'+cl(to)+'>','Subject: =?UTF-8?B?'+b(cl(subject))+'?=','MIME-Version: 1.0','Content-Type: text/plain; charset=utf-8','Content-Transfer-Encoding: base64','',b(text).replace(/(.{76})/g,'$1\r\n'),'.'].join('\r\n');
 const steps=[[null,'220'],['EHLO edunova','250'],...(E.SMTP_USER?[['AUTH LOGIN','334'],[b(E.SMTP_USER),'334'],[b(E.SMTP_PASS||''),'235']]:[]),['MAIL FROM:<'+cl(from)+'>','250'],['RCPT TO:<'+cl(to)+'>','250'],['DATA','354'],[msg,'250'],['QUIT','221']];
 return new Promise((ok,no)=>{let i=0,buf='';const s=(E.SMTP_SECURE==='0'?net:tls).connect(+E.SMTP_PORT||465,E.SMTP_HOST);
  s.setTimeout(15000,()=>{s.destroy();no(new Error('timeout SMTP'))});s.on('error',no);
  s.on('data',d=>{buf+=d;const L=buf.split('\r\n');buf=L.pop();for(const l of L){if(!/^\d{3} /.test(l))continue;if(!l.startsWith(steps[i][1])){s.destroy();return no(new Error('SMTP: '+l))}i++;if(i>=steps.length){s.end();return ok(true)}s.write(steps[i][0]+'\r\n')}})})}
async function deliver(to,subject,text){try{if(await sendMail(to,subject,text))return true}catch(e){console.error('[SMTP]',e.message)}console.log(`[E-MAIL NETRIMIS] către ${to}: ${text.replace(/\n/g,' | ')}`);return false}
const activationText=(n,c)=>`Salut, ${n}!\n\nContul tău EduNova a fost creat. Setează parola aici (link valabil 72 de ore):\n${BASE}/?code=${c}\n\nDacă nu te așteptai la acest mesaj, ignoră-l.`;
const notify=(ids,t)=>ids.forEach(i=>run('INSERT INTO notifications(user_id,text,at) VALUES(?,?,?)',i,t,now()));
const EMAIL=/^\S+@\S+\.\S+$/;
// ---- Fișiere atașate: listă albă de tipuri, verificare conținut, nume aleatoriu pe disc ----
const UP=process.env.UPLOAD_DIR||path.join(__dirname,'uploads');fs.mkdirSync(UP,{recursive:true});
const zip=b=>b.subarray(0,4).equals(Buffer.from([0x50,0x4b,3,4])),jpg=b=>b[0]===0xff&&b[1]===0xd8&&b[2]===0xff;
const FT={pdf:['application/pdf',b=>b.subarray(0,4).toString()==='%PDF'],png:['image/png',b=>b.subarray(0,4).equals(Buffer.from([0x89,0x50,0x4e,0x47]))],jpg:['image/jpeg',jpg],jpeg:['image/jpeg',jpg],
 docx:['application/vnd.openxmlformats-officedocument.wordprocessingml.document',zip],xlsx:['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',zip],pptx:['application/vnd.openxmlformats-officedocument.presentationml.presentation',zip],txt:['text/plain; charset=utf-8',b=>!b.includes(0)]};
// ---- Parole (scrypt) și sesiuni ----
const hash=p=>{const s=crypto.randomBytes(16);return s.toString('hex')+':'+crypto.scryptSync(p,s,64).toString('hex')};
const check=(p,h)=>{try{const[s,k]=h.split(':');return crypto.timingSafeEqual(crypto.scryptSync(p,Buffer.from(s,'hex'),64),Buffer.from(k,'hex'))}catch{return false}};
const sh=t=>crypto.createHash('sha256').update(t).digest('hex');
const cookie=r=>(r.headers.cookie||'').split(/;\s*/).find(c=>c.startsWith('sid='))?.slice(4);
const sessionUser=r=>{const t=cookie(r);if(!t)return null;const s=one('SELECT user_id,expires FROM sessions WHERE token_hash=?',sh(t));return s&&s.expires>Date.now()?one('SELECT id,school_id,role,name,email FROM users WHERE id=?',s.user_id):null};
const hits=new Map();const limited=ip=>{const n=(hits.get(ip)||[]).filter(t=>Date.now()-t<6e4);n.push(Date.now());hits.set(ip,n);return n.length>10};
// ---- Date demonstrative (conturi marcate is_demo) ----
function seed(){
 if(one('SELECT 1 x FROM users'))return;
 const pw=hash(process.env.DEMO_PASSWORD||'Demo1234!');
 const sid=Number(run("INSERT INTO schools(name,is_demo) VALUES('Liceul Teoretic Demo',1)").lastInsertRowid);
 const U=(role,name,key,sc=sid)=>Number(run('INSERT INTO users(school_id,role,name,email,pass_hash,email_verified,is_demo) VALUES(?,?,?,?,?,1,1)',sc,role,name,key+'@demo.edunova.ro',pw).lastInsertRowid);
 U('admin','Administrator Demo','admin',null);U('director','Director Demo','director');
 const dg=U('diriginte','Ana Popescu (diriginte)','diriginte'),pr=U('profesor','Mihai Ionescu','profesor'),el=U('elev','Elev Demo','elev'),el2=U('elev','Maria Demo','elev2'),pa=U('parinte','Părinte Demo','parinte');
 const cl=Number(run('INSERT INTO classes(school_id,name,year,homeroom_id) VALUES(?,?,?,?)',sid,'a IX-a A','2026-2027',dg).lastInsertRowid);
 const sb=n=>Number(run('INSERT INTO subjects(school_id,name) VALUES(?,?)',sid,n).lastInsertRowid),ma=sb('Matematică'),ro=sb('Limba română');
 [el,el2].forEach(s=>run('INSERT INTO enrollments VALUES(?,?)',s,cl));
 run('INSERT INTO teaching VALUES(?,?,?)',pr,cl,ma);run('INSERT INTO teaching VALUES(?,?,?)',dg,cl,ro);run('INSERT INTO parent_links VALUES(?,?)',pa,el);
 [[el,ma,9,pr],[el,ma,8,pr],[el,ro,10,dg],[el2,ma,7,pr],[el2,ro,9,dg]].forEach(([s,b,x,t],i)=>run('INSERT INTO grades(school_id,student_id,subject_id,teacher_id,value,date) VALUES(?,?,?,?,?,?)',sid,s,b,t,x,'2026-10-0'+(i+1)));
 run('INSERT INTO absences(school_id,student_id,subject_id,date) VALUES(?,?,?,?)',sid,el,ma,'2026-10-07');
 run('INSERT INTO timetable VALUES(?,?,?,?,?,?)',cl,ma,pr,1,1,'12');run('INSERT INTO timetable VALUES(?,?,?,?,?,?)',cl,ro,dg,2,3,'8');
 const I=(a,s,k,t,b,d)=>run('INSERT INTO items(school_id,class_id,subject_id,author_id,kind,title,body,due,created) VALUES(?,?,?,?,?,?,?,?,?)',sid,cl,s,a,k,t,b,d,now());
 I(pr,ma,'tema','Exerciții pag. 42','Nr. 1–5','2026-10-20');I(dg,ro,'test','Test recapitulare','Capitolul 1','2026-10-28');I(dg,null,'anunt','Ședință cu părinții','Joi, ora 18:00',null);
}
// ---- Producție: administrator inițial din variabile de mediu; datele demo doar dacă SEED_DEMO=1 (implicit doar în dezvoltare) ----
if(process.env.ADMIN_EMAIL&&process.env.ADMIN_PASSWORD&&!one("SELECT 1 x FROM users WHERE role='admin'"))run("INSERT INTO users(school_id,role,name,email,pass_hash,email_verified) VALUES(NULL,'admin','Administrator platformă',?,?,1)",process.env.ADMIN_EMAIL.toLowerCase(),hash(process.env.ADMIN_PASSWORD));
if(process.env.SEED_DEMO==='1'||(process.env.NODE_ENV!=='production'&&process.env.SEED_DEMO!=='0'))seed();
// ---- Copie de siguranță zilnică (VACUUM INTO) dacă BACKUP_DIR este setat ----
if(process.env.BACKUP_DIR){fs.mkdirSync(process.env.BACKUP_DIR,{recursive:true});const bk=()=>{const f=path.join(process.env.BACKUP_DIR,'edunova-'+now().slice(0,10)+'.db');if(!fs.existsSync(f))db.exec(`VACUUM INTO '${f.replace(/'/g,"''")}'`)};bk();setInterval(bk,36e5)}
const clientIp=r=>process.env.TRUST_PROXY==='1'?(String(r.headers['x-forwarded-for']||'').split(',')[0].trim()||r.socket.remoteAddress):r.socket.remoteAddress;
// ---- Permisiuni: ce elevi poate vedea fiecare rol (în limitele școlii) ----
function visible(u){
 if(u.role==='elev')return[u.id];
 if(u.role==='parinte')return col('SELECT student_id x FROM parent_links WHERE parent_id=?',u.id);
 if(u.role==='director')return col("SELECT id x FROM users WHERE role='elev' AND school_id=?",u.school_id);
 if(u.role==='profesor'||u.role==='diriginte')return col('SELECT DISTINCT student_id x FROM enrollments WHERE class_id IN(SELECT class_id FROM teaching WHERE teacher_id=? UNION SELECT id FROM classes WHERE homeroom_id=?)',u.id,u.id);
 return[]; // administratorul platformei nu are acces la datele școlare
}
const STATIC={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']};
http.createServer(async(req,res)=>{
 const send=(c,o,h={})=>{res.writeHead(c,{'Content-Type':'application/json','X-Content-Type-Options':'nosniff',...h});res.end(JSON.stringify(o))};
 const fail=(s,m)=>{throw Object.assign(new Error(m),{status:s})};
 try{
  const p=new URL(req.url,'http://x').pathname,m=req.method;
  if(STATIC[p]&&m==='GET'){res.writeHead(200,{'Content-Type':STATIC[p][1]+'; charset=utf-8','Content-Security-Policy':"default-src 'self'",'X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'});return res.end(fs.readFileSync(path.join(__dirname,'public',STATIC[p][0])))}
  if(!p.startsWith('/api/'))fail(404,'Negăsit');
  let body={};if(m!=='GET'){if(!(req.headers['content-type']||'').includes('application/json'))fail(415,'Tip de conținut invalid');let b='';req.setEncoding('utf8');for await(const c of req){b+=c;if(b.length>(p==='/api/attachments'?5e6:1e5))fail(413,'Cerere prea mare')}body=b?JSON.parse(b):{}}
  if(p==='/api/login'&&m==='POST'){
   if(limited(clientIp(req)))fail(429,'Prea multe încercări. Așteaptă un minut.');
   const r=one('SELECT * FROM users WHERE email=?',String(body.email||'').toLowerCase());
   if(!r||!check(String(body.password||''),r.pass_hash))fail(401,'E-mail sau parolă incorecte');
   const t=crypto.randomBytes(32).toString('hex');run('INSERT INTO sessions VALUES(?,?,?)',sh(t),r.id,Date.now()+864e5);audit(r,'login',{});
   return send(200,{ok:1},{'Set-Cookie':`sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`+(process.env.NODE_ENV==='production'?'; Secure':'')});
  }
  if(p==='/api/forgot'&&m==='POST'){
   if(limited(clientIp(req)))fail(429,'Prea multe încercări. Așteaptă un minut.');
   const e=String(body.email||'').trim().toLowerCase(),r=one('SELECT id FROM users WHERE email=?',e);
   if(r)deliver(e,'Resetare parolă EduNova',`Ai cerut resetarea parolei. Link (valabil 1 oră):\n${BASE}/?code=${mkInvite(r.id,'reset',1)}\n\nDacă nu ai cerut tu, ignoră mesajul.`);
   return send(200,{ok:1});
  }
  if(p==='/api/redeem'&&m==='POST'){
   if(limited(clientIp(req)))fail(429,'Prea multe încercări. Așteaptă un minut.');
   const pw=String(body.password||'');if(pw.length<8||!/\d/.test(pw)||!/[A-Za-z]/.test(pw))fail(400,'Parola trebuie să aibă minim 8 caractere, litere și cifre');
   const iv=one('SELECT * FROM invites WHERE token_hash=?',sh(String(body.code||'')));if(!iv||iv.expires<Date.now())fail(400,'Cod invalid sau expirat');
   run('UPDATE users SET pass_hash=?,email_verified=1 WHERE id=?',hash(pw),iv.user_id);run('DELETE FROM invites WHERE user_id=?',iv.user_id);run('DELETE FROM sessions WHERE user_id=?',iv.user_id);
   audit({school_id:one('SELECT school_id x FROM users WHERE id=?',iv.user_id).x,id:iv.user_id},'password.set',{kind:iv.kind});return send(200,{ok:1});
  }
  const u=sessionUser(req);if(!u)fail(401,'Autentificare necesară');
  const can=(...r)=>{if(!r.includes(u.role))fail(403,'Acces interzis')};
  const ids=visible(u),IN=ids.map(()=>'?').join(',')||'NULL';
  const own=id=>{if(!ids.includes(+id))fail(403,'Elev în afara permisiunilor tale')};
  const teaches=(s,b)=>{if(!one('SELECT 1 x FROM teaching t JOIN enrollments e ON e.class_id=t.class_id WHERE t.teacher_id=? AND e.student_id=? AND t.subject_id=?',u.id,s,b))fail(403,'Nu predai această materie acestui elev')};
  const dateOk=d=>/^\d{4}-\d{2}-\d{2}$/.test(d)||fail(400,'Dată invalidă');
  if(p==='/api/schools'&&m==='POST'){can('admin');const n=String(body.name||'').trim().slice(0,150),dn=String(body.director_name||'').trim().slice(0,100),de=String(body.director_email||'').trim().toLowerCase();
   if(!n||!dn||!EMAIL.test(de))fail(400,'Date invalide');if(one('SELECT 1 x FROM users WHERE email=?',de))fail(409,'E-mail deja folosit');
   const sid=Number(run('INSERT INTO schools(name) VALUES(?)',n).lastInsertRowid),id=Number(run("INSERT INTO users(school_id,role,name,email,pass_hash) VALUES(?,'director',?,?,'x:x')",sid,dn,de).lastInsertRowid);
   audit({school_id:sid,id:u.id},'school.create',{sid});const code=mkInvite(id,'activate',72);return send(201,{code,emailed:await deliver(de,'Activare cont director EduNova',activationText(dn,code))})}
  if(p.startsWith('/api/admin/')){
   can('director');const sc=u.school_id;
   const mine=(t,id,roles)=>one(`SELECT 1 x FROM ${t} WHERE id=? AND school_id=?`+(roles?` AND role IN(${roles.map(()=>'?')})`:''),+id,sc,...(roles||[]))||fail(400,'Element din afara școlii tale sau invalid');
   if(p==='/api/admin/data')return send(200,{classes:all('SELECT c.id,c.name,c.year,h.name homeroom,(SELECT COUNT(*) FROM enrollments WHERE class_id=c.id) students FROM classes c LEFT JOIN users h ON h.id=c.homeroom_id WHERE c.school_id=?',sc),subjects:all('SELECT id,name FROM subjects WHERE school_id=?',sc),teaching:all('SELECT t.teacher_id,t.class_id,t.subject_id,u.name teacher,c.name class,s.name subject FROM teaching t JOIN users u ON u.id=t.teacher_id JOIN classes c ON c.id=t.class_id JOIN subjects s ON s.id=t.subject_id WHERE c.school_id=?',sc),users:all("SELECT id,name,role,email,email_verified FROM users WHERE school_id=? AND role!='director' ORDER BY role,name",sc)});
   if(m!=='POST')fail(404,'Negăsit');
   if(p==='/api/admin/users'){const{role}=body,n=String(body.name||'').trim().slice(0,100),e=String(body.email||'').trim().toLowerCase();
    if(!['elev','parinte','profesor','diriginte'].includes(role))fail(400,'Rol invalid');if(!n||!EMAIL.test(e))fail(400,'Nume sau e-mail invalid');if(one('SELECT 1 x FROM users WHERE email=?',e))fail(409,'E-mail deja folosit');
    const id=Number(run('INSERT INTO users(school_id,role,name,email,pass_hash) VALUES(?,?,?,?,?)',sc,role,n,e,'x:x').lastInsertRowid);audit(u,'user.create',{id,role});const code=mkInvite(id,'activate',72);return send(201,{id,code,emailed:await deliver(e,'Activare cont EduNova',activationText(n,code))})}
   if(p==='/api/admin/invite'){mine('users',body.user_id);const t=mkInvite(+body.user_id,'activate',72),x=one('SELECT name,email FROM users WHERE id=?',+body.user_id);audit(u,'invite.create',{user:+body.user_id});return send(200,{code:t,emailed:await deliver(x.email,'Cod de activare EduNova',activationText(x.name,t))})}
   if(p==='/api/admin/classes'){const n=String(body.name||'').trim().slice(0,50),y=String(body.year||'').trim().slice(0,20);if(!n||!y)fail(400,'Nume și an obligatorii');const id=Number(run('INSERT INTO classes(school_id,name,year) VALUES(?,?,?)',sc,n,y).lastInsertRowid);audit(u,'class.create',{id});return send(201,{id})}
   if(p==='/api/admin/subjects'){const n=String(body.name||'').trim().slice(0,80);if(!n)fail(400,'Nume obligatoriu');const id=Number(run('INSERT INTO subjects(school_id,name) VALUES(?,?)',sc,n).lastInsertRowid);audit(u,'subject.create',{id});return send(201,{id})}
   if(p==='/api/admin/timetable'){const{class_id:c,subject_id:s,teacher_id:t}=body,d=+body.weekday,sl=+body.slot;mine('classes',c);
    if(!one('SELECT 1 x FROM teaching WHERE class_id=? AND subject_id=? AND teacher_id=?',+c,+s,+t))fail(400,'Profesorul nu este alocat acestei clase și materii');
    if(!(d>=1&&d<=5&&sl>=1&&sl<=8))fail(400,'Zi sau oră invalidă');run('INSERT OR REPLACE INTO timetable VALUES(?,?,?,?,?,?)',+c,+s,+t,d,sl,String(body.room||'').slice(0,20));audit(u,'timetable.set',{c,d,sl});return send(200,{ok:1})}
   if(p==='/api/admin/assign'){const b=body,t=b.type;
    if(t==='enroll'){mine('users',b.student_id,['elev']);mine('classes',b.class_id);run('INSERT OR IGNORE INTO enrollments VALUES(?,?)',+b.student_id,+b.class_id)}
    else if(t==='teach'){mine('users',b.teacher_id,['profesor','diriginte']);mine('classes',b.class_id);mine('subjects',b.subject_id);run('INSERT OR IGNORE INTO teaching VALUES(?,?,?)',+b.teacher_id,+b.class_id,+b.subject_id)}
    else if(t==='parent'){mine('users',b.parent_id,['parinte']);mine('users',b.student_id,['elev']);run('INSERT OR IGNORE INTO parent_links VALUES(?,?)',+b.parent_id,+b.student_id)}
    else if(t==='homeroom'){mine('users',b.teacher_id,['diriginte']);mine('classes',b.class_id);run('UPDATE classes SET homeroom_id=? WHERE id=?',+b.teacher_id,+b.class_id)}
    else fail(400,'Tip invalid');
    audit(u,'assign.'+t,b);return send(200,{ok:1})}
   fail(404,'Negăsit');
  }
  const CL=u.role==='elev'?col('SELECT class_id x FROM enrollments WHERE student_id=?',u.id):u.role==='parinte'?col('SELECT DISTINCT class_id x FROM enrollments WHERE student_id IN(SELECT student_id FROM parent_links WHERE parent_id=?)',u.id):u.role==='director'?col('SELECT id x FROM classes WHERE school_id=?',u.school_id):(u.role==='profesor'||u.role==='diriginte')?col('SELECT class_id x FROM teaching WHERE teacher_id=? UNION SELECT id FROM classes WHERE homeroom_id=?',u.id,u.id):[],CIN=CL.map(()=>'?').join(',')||'NULL';
  const WORK=['tema','test','proiect','material'],NEWS=['anunt','eveniment'],READ=['elev','parinte','profesor','diriginte','director'];
  if(p==='/api/timetable'){can(...READ);return send(200,{timetable:all(`SELECT c.name class,s.name subject,t.name teacher,x.weekday,x.slot,x.room FROM timetable x JOIN classes c ON c.id=x.class_id JOIN subjects s ON s.id=x.subject_id JOIN users t ON t.id=x.teacher_id WHERE x.class_id IN(${CIN})`+(u.role==='profesor'||u.role==='diriginte'?' AND x.teacher_id='+u.id:'')+' ORDER BY c.name,x.weekday,x.slot',...CL)})}
  if(p==='/api/item-targets'){can('profesor','diriginte','director');let t;
   if(u.role==='director')t=[{class_id:null,class:'Toată școala'},...all('SELECT id class_id,name class FROM classes WHERE school_id=?',u.school_id)];
   else{t=all('SELECT t.class_id,c.name class,t.subject_id,s.name subject FROM teaching t JOIN classes c ON c.id=t.class_id JOIN subjects s ON s.id=t.subject_id WHERE t.teacher_id=?',u.id);if(u.role==='diriginte')t.push(...all('SELECT id class_id,name class FROM classes WHERE homeroom_id=?',u.id))}
   return send(200,{targets:t})}
  if(p==='/api/items'&&m==='GET'){can(...READ);const ks=(new URL(req.url,'http://x').searchParams.get('kinds')||'').split(',').filter(k=>WORK.includes(k)||NEWS.includes(k));if(!ks.length)fail(400,'Tip invalid');
   const items=all(`SELECT i.id,i.kind,i.title,i.body,i.due,i.author_id,c.name class,s.name subject,a.name author FROM items i LEFT JOIN classes c ON c.id=i.class_id LEFT JOIN subjects s ON s.id=i.subject_id JOIN users a ON a.id=i.author_id WHERE i.school_id=? AND i.kind IN(${ks.map(()=>'?')}) AND (i.class_id IS NULL OR i.class_id IN(${CIN})) ORDER BY COALESCE(i.due,i.created)`,u.school_id,...ks,...CL);const af=items.length?all(`SELECT id,item_id,name,size FROM attachments WHERE item_id IN(${items.map(()=>'?')})`,...items.map(x=>x.id)):[];items.forEach(x=>x.files=af.filter(a=>a.item_id===x.id));return send(200,{me:u.id,items})}
  if(p==='/api/items'&&m==='POST'){can('profesor','diriginte','director');const{kind,class_id:c,subject_id:s}=body,title=String(body.title||'').trim().slice(0,150),text=String(body.body||'').slice(0,2000),due=body.due||null;
   if(!title)fail(400,'Titlul este obligatoriu');if(due)dateOk(due);
   if(WORK.includes(kind)){if(!one('SELECT 1 x FROM teaching WHERE teacher_id=? AND class_id=? AND subject_id=?',u.id,+c,+s))fail(403,'Nu predai această materie acestei clase');if(kind!=='material'&&!due)fail(400,'Termenul este obligatoriu')}
   else if(NEWS.includes(kind)){if(kind==='eveniment'&&!due)fail(400,'Data este obligatorie');
    if(u.role==='director'){if(c&&!one('SELECT 1 x FROM classes WHERE id=? AND school_id=?',+c,u.school_id))fail(403,'Clasă în afara școlii tale')}
    else if(u.role==='diriginte'){if(!c||!one('SELECT 1 x FROM classes WHERE id=? AND homeroom_id=?',+c,u.id))fail(403,'Poți posta doar pentru clasa la care ești diriginte')}
    else fail(403,'Doar dirigintele sau directorul pot posta anunțuri și evenimente')}
   else fail(400,'Tip invalid');
   const id=Number(run('INSERT INTO items(school_id,class_id,subject_id,author_id,kind,title,body,due,created) VALUES(?,?,?,?,?,?,?,?,?)',u.school_id,c?+c:null,WORK.includes(kind)?+s:null,u.id,kind,title,text,due,now()).lastInsertRowid);audit(u,'item.create',{id,kind});return send(201,{id})}
  const im=p.match(/^\/api\/items\/(\d+)$/);
  if(im&&m==='DELETE'){const i=one('SELECT * FROM items WHERE id=? AND school_id=?',+im[1],u.school_id);if(!i||(i.author_id!==u.id&&u.role!=='director'))fail(403,'Nu poți șterge acest element');run('DELETE FROM items WHERE id=?',i.id);audit(u,'item.delete',{id:i.id,kind:i.kind});return send(200,{ok:1})}
  // ---- Connect: mesagerie cu permisiuni (doar contacte permise de școală) ----
  const contactIds=()=>{const s=new Set(),add=a=>a.forEach(x=>x&&s.add(x));
   add(col("SELECT id x FROM users WHERE school_id=? AND role='director'",u.school_id));
   if(u.role==='director')add(col("SELECT id x FROM users WHERE school_id=? AND role!='admin'",u.school_id));
   else{const E=`SELECT student_id x FROM enrollments WHERE class_id IN(${CIN})`;
    add(col(`SELECT teacher_id x FROM teaching WHERE class_id IN(${CIN})`,...CL));add(col(`SELECT homeroom_id x FROM classes WHERE id IN(${CIN})`,...CL));
    if(u.role==='elev')add(col(E,...CL));
    if(u.role==='profesor'||u.role==='diriginte'){add(col(E,...CL));add(col(`SELECT parent_id x FROM parent_links WHERE student_id IN(${E})`,...CL));add(col("SELECT id x FROM users WHERE school_id=? AND role IN('profesor','diriginte')",u.school_id))}}
   s.delete(u.id);return s};
  const mem=id=>one('SELECT 1 x FROM conv_members WHERE conv_id=? AND user_id=?',+id,u.id)||fail(403,'Nu faci parte din această conversație');
  if(p==='/api/contacts'){can(...READ);const a=[...contactIds()];return send(200,{contacts:a.length?all(`SELECT id,name,role FROM users WHERE id IN(${a.map(()=>'?')}) ORDER BY role,name`,...a):[]})}
  if(p==='/api/conversations'&&m==='GET'){can(...READ);return send(200,{conversations:all(`SELECT c.id,c.title,c.is_group,(SELECT group_concat(us.name,', ') FROM conv_members cm JOIN users us ON us.id=cm.user_id WHERE cm.conv_id=c.id AND cm.user_id!=?) others,(SELECT body FROM messages WHERE conv_id=c.id ORDER BY id DESC LIMIT 1) last,(SELECT COUNT(*) FROM messages WHERE conv_id=c.id AND id>m.last_read AND sender_id!=?) unread,COALESCE((SELECT MAX(id) FROM messages WHERE conv_id=c.id),0) lastid FROM conversations c JOIN conv_members m ON m.conv_id=c.id AND m.user_id=? ORDER BY lastid DESC`,u.id,u.id,u.id)})}
  if(p==='/api/conversations'&&m==='POST'){can(...READ);const ms=[...new Set((body.members||[]).map(Number))],ok=contactIds(),text=String(body.body||'').trim().slice(0,2000);let cid;
   if(!ms.length||!ms.every(x=>ok.has(x)))fail(403,'Nu ai voie să scrii acestor persoane');if(!text)fail(400,'Mesajul este gol');
   if(ms.length===1)cid=one('SELECT c.id FROM conversations c WHERE c.is_group=0 AND EXISTS(SELECT 1 FROM conv_members WHERE conv_id=c.id AND user_id=?) AND EXISTS(SELECT 1 FROM conv_members WHERE conv_id=c.id AND user_id=?)',u.id,ms[0])?.id;
   else{if(!['profesor','diriginte','director'].includes(u.role))fail(403,'Doar personalul școlii poate crea grupuri');if(!String(body.title||'').trim())fail(400,'Titlul grupului este obligatoriu')}
   if(!cid){cid=Number(run('INSERT INTO conversations(school_id,title,is_group,created_by) VALUES(?,?,?,?)',u.school_id,ms.length>1?String(body.title).trim().slice(0,100):null,ms.length>1?1:0,u.id).lastInsertRowid);[u.id,...ms].forEach(x=>run('INSERT INTO conv_members(conv_id,user_id) VALUES(?,?)',cid,x))}
   run('INSERT INTO messages(conv_id,sender_id,body,at) VALUES(?,?,?,?)',cid,u.id,text,now());notify(ms,'Mesaj nou de '+u.name);return send(201,{id:cid})}
  const cm=p.match(/^\/api\/conversations\/(\d+)\/messages$/);
  if(cm&&m==='GET'){can(...READ);mem(cm[1]);const q=(new URL(req.url,'http://x').searchParams.get('q')||'').trim().slice(0,100),c=one('SELECT * FROM conversations WHERE id=?',+cm[1]);
   const title=c.title||col('SELECT us.name x FROM conv_members m JOIN users us ON us.id=m.user_id WHERE m.conv_id=? AND m.user_id!=?',c.id,u.id).join(', ');
   const msgs=all('SELECT m.id,m.sender_id,s.name sender,m.body,m.at FROM messages m JOIN users s ON s.id=m.sender_id WHERE m.conv_id=?'+(q?" AND m.body LIKE ? ESCAPE '\\'":'')+' ORDER BY m.id',c.id,...(q?['%'+q.replace(/[\\%_]/g,'\\$&')+'%']:[]));
   const af=msgs.length?all(`SELECT id,message_id,name,size FROM attachments WHERE message_id IN(${msgs.map(()=>'?')})`,...msgs.map(x=>x.id)):[];msgs.forEach(x=>x.files=af.filter(a=>a.message_id===x.id));
   run('UPDATE conv_members SET last_read=COALESCE((SELECT MAX(id) FROM messages WHERE conv_id=?),0) WHERE conv_id=? AND user_id=?',c.id,c.id,u.id);return send(200,{title,messages:msgs})}
  if(cm&&m==='POST'){can(...READ);mem(cm[1]);const t=String(body.body||'').trim().slice(0,2000);if(!t)fail(400,'Mesajul este gol');const mid=Number(run('INSERT INTO messages(conv_id,sender_id,body,at) VALUES(?,?,?,?)',+cm[1],u.id,t,now()).lastInsertRowid);notify(col('SELECT user_id x FROM conv_members WHERE conv_id=? AND user_id!=?',+cm[1],u.id),'Mesaj nou de '+u.name);return send(201,{id:mid})}
  const rm=p.match(/^\/api\/messages\/(\d+)\/report$/);
  if(rm&&m==='POST'){can(...READ);const g=one('SELECT * FROM messages WHERE id=?',+rm[1]);if(!g)fail(404,'Mesaj inexistent');mem(g.conv_id);if(g.sender_id===u.id)fail(400,'Nu îți poți raporta propriul mesaj');
   run('INSERT INTO reports(school_id,message_id,reporter_id,reason,at) VALUES(?,?,?,?,?)',u.school_id,g.id,u.id,String(body.reason||'').slice(0,300),now());notify(col("SELECT id x FROM users WHERE school_id=? AND role='director'",u.school_id),'Mesaj raportat');audit(u,'message.report',{id:g.id});return send(201,{ok:1})}
  if(p==='/api/reports'&&m==='GET'){can('director');return send(200,{reports:all('SELECT r.id,r.reason,r.at,r.status,m.body,s.name sender,rp.name reporter FROM reports r JOIN messages m ON m.id=r.message_id JOIN users s ON s.id=m.sender_id JOIN users rp ON rp.id=r.reporter_id WHERE r.school_id=? ORDER BY r.id DESC',u.school_id)})}
  const rr=p.match(/^\/api\/reports\/(\d+)\/close$/);
  if(rr&&m==='POST'){can('director');if(!run("UPDATE reports SET status='închis' WHERE id=? AND school_id=?",+rr[1],u.school_id).changes)fail(404,'Raport inexistent');audit(u,'report.close',{id:+rr[1]});return send(200,{ok:1})}
  // ---- Notificări ----
  if(p==='/api/notifications'&&m==='GET')return send(200,{unseen:one('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND seen=0',u.id).n,notifications:all('SELECT id,text,at,seen FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30',u.id)});
  if(p==='/api/notifications/read'&&m==='POST'){run('UPDATE notifications SET seen=1 WHERE user_id=?',u.id);return send(200,{ok:1})}
  // ---- Cereri și formulare ----
  const KINDS=['Adeverință de elev','Învoire','Altă cerere'],RQ='SELECT r.*,us.name who FROM requests r JOIN users us ON us.id=r.user_id WHERE ';
  if(p==='/api/requests'&&m==='GET'){can('elev','parinte','director');return send(200,{requests:u.role==='director'?all(RQ+'r.school_id=? ORDER BY r.id DESC',u.school_id):all(RQ+'r.user_id=? ORDER BY r.id DESC',u.id)})}
  if(p==='/api/requests'&&m==='POST'){can('elev','parinte');const t=String(body.body||'').trim().slice(0,1000);if(!KINDS.includes(body.kind)||!t)fail(400,'Tip sau text invalid');run('INSERT INTO requests(school_id,user_id,kind,body,at) VALUES(?,?,?,?,?)',u.school_id,u.id,body.kind,t,now());notify(col("SELECT id x FROM users WHERE school_id=? AND role='director'",u.school_id),'Cerere nouă: '+body.kind);return send(201,{ok:1})}
  const qm=p.match(/^\/api\/requests\/(\d+)\/answer$/);
  if(qm&&m==='POST'){can('director');const r=one('SELECT * FROM requests WHERE id=? AND school_id=?',+qm[1],u.school_id);if(!r)fail(404,'Cerere inexistentă');if(!['aprobată','respinsă'].includes(body.status))fail(400,'Stare invalidă');run('UPDATE requests SET status=?,answer=? WHERE id=?',body.status,String(body.answer||'').slice(0,500),r.id);notify([r.user_id],`Cererea ta (${r.kind}) a fost ${body.status}`);audit(u,'request.answer',{id:r.id,status:body.status});return send(200,{ok:1})}
  // ---- Statistici (doar în platformă, fără export) ----
  if(p==='/api/stats'){can('director');const s=u.school_id;return send(200,{bySubject:all('SELECT s.name subject,ROUND(AVG(g.value),2) avg,COUNT(*) n FROM grades g JOIN subjects s ON s.id=g.subject_id WHERE g.school_id=? GROUP BY s.id',s),byClass:all('SELECT c.name class,(SELECT COUNT(*) FROM enrollments WHERE class_id=c.id) students,ROUND((SELECT AVG(g.value) FROM grades g WHERE g.student_id IN(SELECT student_id FROM enrollments WHERE class_id=c.id)),2) avg FROM classes c WHERE c.school_id=?',s),absences:one('SELECT COUNT(*) total,COALESCE(SUM(excused),0) excused FROM absences WHERE school_id=?',s)})}
  // ---- Atașamente ----
  if(p==='/api/attachments'&&m==='POST'){can(...READ);const{target,id}=body,name=String(body.name||'').replace(/[\\/\r\n"]/g,'_').slice(0,100),ext=(name.split('.').pop()||'').toLowerCase(),ft=FT[ext];
   if(!ft)fail(400,'Tip de fișier nepermis (PDF, PNG, JPG, DOCX, XLSX, PPTX, TXT)');
   const buf=Buffer.from(String(body.data||''),'base64');if(!buf.length||buf.length>3*1024*1024)fail(400,'Fișierul trebuie să aibă între 1 B și 3 MB');if(!ft[1](buf))fail(400,'Conținutul nu corespunde tipului de fișier');
   let c2;
   if(target==='message'){const g=one('SELECT * FROM messages WHERE id=? AND sender_id=?',+id,u.id);if(!g)fail(403,'Poți atașa fișiere doar la mesajele tale');mem(g.conv_id);c2='message_id'}
   else if(target==='item'){if(!one('SELECT 1 x FROM items WHERE id=? AND author_id=? AND school_id=?',+id,u.id,u.school_id))fail(403,'Poți atașa fișiere doar la elementele tale');c2='item_id'}
   else fail(400,'Țintă invalidă');
   if(one(`SELECT COUNT(*) n FROM attachments WHERE ${c2}=?`,+id).n>=5)fail(400,'Maxim 5 fișiere');
   const file=crypto.randomBytes(16).toString('hex');fs.writeFileSync(path.join(UP,file),buf);
   const aid=Number(run(`INSERT INTO attachments(school_id,${c2},uploader_id,name,ext,size,file,at) VALUES(?,?,?,?,?,?,?,?)`,u.school_id,+id,u.id,name,ext,buf.length,file,now()).lastInsertRowid);audit(u,'attachment.upload',{id:aid,name});return send(201,{id:aid})}
  const am=p.match(/^\/api\/attachments\/(\d+)$/);
  if(am){can(...READ);const a=one('SELECT * FROM attachments WHERE id=? AND school_id=?',+am[1],u.school_id)||fail(404,'Fișier inexistent');
   if(m==='GET'){if(a.message_id)mem(one('SELECT conv_id x FROM messages WHERE id=?',a.message_id).x);else{const i=one('SELECT class_id FROM items WHERE id=?',a.item_id);if(i.class_id&&!CL.includes(i.class_id))fail(403,'Acces interzis')}
    res.writeHead(200,{'Content-Type':FT[a.ext][0],'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(a.name)}`,'X-Content-Type-Options':'nosniff','Content-Security-Policy':'sandbox','Cache-Control':'private, no-store'});return res.end(fs.readFileSync(path.join(UP,a.file)))}
   if(m==='DELETE'){if(a.uploader_id!==u.id&&u.role!=='director')fail(403,'Nu poți șterge acest fișier');run('DELETE FROM attachments WHERE id=?',a.id);fs.rmSync(path.join(UP,a.file),{force:true});audit(u,'attachment.delete',{id:a.id});return send(200,{ok:1})}}
  if(p==='/api/me')return send(200,{user:u});
  if(p==='/api/logout'&&m==='POST'){run('DELETE FROM sessions WHERE token_hash=?',sh(cookie(req)));return send(200,{ok:1},{'Set-Cookie':'sid=; Max-Age=0; Path=/'})}
  if(p==='/api/schools'){can('admin');return send(200,{schools:all('SELECT s.id,s.name,s.is_demo,(SELECT COUNT(*) FROM users WHERE school_id=s.id) users FROM schools s')})}
  if(p==='/api/targets'){can('profesor','diriginte');return send(200,{targets:all('SELECT DISTINCT st.id student_id,st.name student,sb.id subject_id,sb.name subject FROM teaching t JOIN enrollments e ON e.class_id=t.class_id JOIN users st ON st.id=e.student_id JOIN subjects sb ON sb.id=t.subject_id WHERE t.teacher_id=?',u.id)})}
  if(p==='/api/audit'){can('director');return send(200,{audit:all('SELECT a.at,a.action,a.detail,u.name FROM audit a LEFT JOIN users u ON u.id=a.user_id WHERE a.school_id=? ORDER BY a.id DESC LIMIT 100',u.school_id)})}
  if(p==='/api/grades'&&m==='GET'){can('elev','parinte','profesor','diriginte','director');const t=u.role==='profesor'?' AND g.teacher_id='+u.id:'';return send(200,{grades:all(`SELECT g.id,g.student_id,st.name student,sb.name subject,g.value,g.note,g.date FROM grades g JOIN users st ON st.id=g.student_id JOIN subjects sb ON sb.id=g.subject_id WHERE g.student_id IN(${IN})${t} ORDER BY g.date`,...ids)})}
  if(p==='/api/grades'&&m==='POST'){can('profesor','diriginte');const{student_id:s,subject_id:b,value:x,note}=body;own(s);teaches(s,b);if(!Number.isInteger(x)||x<1||x>10)fail(400,'Nota trebuie să fie între 1 și 10');const id=Number(run('INSERT INTO grades(school_id,student_id,subject_id,teacher_id,value,note,date) VALUES(?,?,?,?,?,?,?)',u.school_id,s,b,u.id,x,String(note||'').slice(0,200),now().slice(0,10)).lastInsertRowid);audit(u,'grade.create',{id,s,b,x});notify([+s,...col('SELECT parent_id x FROM parent_links WHERE student_id=?',+s)],'Notă nouă: '+x);return send(201,{id})}
  let mm=p.match(/^\/api\/grades\/(\d+)$/);
  if(mm&&m==='PATCH'){can('profesor','diriginte');const g=one('SELECT * FROM grades WHERE id=? AND teacher_id=?',+mm[1],u.id);if(!g)fail(404,'Notă inexistentă');const x=body.value;if(!Number.isInteger(x)||x<1||x>10)fail(400,'Nota trebuie să fie între 1 și 10');run('UPDATE grades SET value=? WHERE id=?',x,g.id);audit(u,'grade.update',{id:g.id,from:g.value,to:x});return send(200,{ok:1})}
  if(p==='/api/absences'&&m==='GET'){can('elev','parinte','profesor','diriginte','director');return send(200,{absences:all(`SELECT a.id,a.student_id,st.name student,sb.name subject,a.date,a.excused,a.reason FROM absences a JOIN users st ON st.id=a.student_id LEFT JOIN subjects sb ON sb.id=a.subject_id WHERE a.student_id IN(${IN}) ORDER BY a.date DESC`,...ids)})}
  if(p==='/api/absences'&&m==='POST'){can('profesor','diriginte');const{student_id:s,subject_id:b,date}=body;own(s);teaches(s,b);dateOk(date);const id=Number(run('INSERT INTO absences(school_id,student_id,subject_id,date) VALUES(?,?,?,?)',u.school_id,s,b,date).lastInsertRowid);audit(u,'absence.create',{id,s,b,date});notify([+s,...col('SELECT parent_id x FROM parent_links WHERE student_id=?',+s)],'Absență nouă la data '+date);return send(201,{id})}
  mm=p.match(/^\/api\/absences\/(\d+)\/excuse$/);
  if(mm&&m==='POST'){can('diriginte');const a=one('SELECT * FROM absences WHERE id=?',+mm[1]);if(!a||!one('SELECT 1 x FROM enrollments e JOIN classes c ON c.id=e.class_id WHERE e.student_id=? AND c.homeroom_id=?',a.student_id,u.id))fail(403,'Doar dirigintele clasei poate motiva absența');const reason=String(body.reason||'').trim().slice(0,200);if(!reason)fail(400,'Motivul este obligatoriu');run('UPDATE absences SET excused=1,reason=? WHERE id=?',reason,a.id);audit(u,'absence.excuse',{id:a.id,reason});return send(200,{ok:1})}
  if(p==='/api/ai'&&m==='POST'){
   const msg=String(body.message||'').trim().slice(0,4000);if(!msg)fail(400,'Mesaj gol');
   if(!process.env.ANTHROPIC_API_KEY)return send(200,{demo:true,reply:'Asistentul AI nu este conectat. Setează ANTHROPIC_API_KEY pe server pentru răspunsuri reale. Acesta este un mesaj demonstrativ, nu un răspuns generat de un model.'});
   const r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',headers:{'x-api-key':process.env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01','content-type':'application/json'},body:JSON.stringify({model:process.env.AI_MODEL||'claude-sonnet-5-5',max_tokens:1000,system:'Ești EduNova AI, asistent educațional pentru școlile din România. Răspunde în română, clar, pas cu pas. Nu ai acces la note sau absențe și nu le poți modifica sau inventa.',messages:[{role:'user',content:msg}]})});
   if(!r.ok)fail(502,'Serviciul AI nu a răspuns');const j=await r.json();return send(200,{demo:false,reply:j.content.filter(c=>c.type==='text').map(c=>c.text).join('\n')});
  }
  fail(404,'Negăsit');
 }catch(e){const s=e.status||(e instanceof SyntaxError?400:500);if(s===500)console.error(e);send(s,{error:e.status?e.message:s===400?'Date invalide':'Eroare internă'})}
}).listen(process.env.PORT||3000,()=>console.log('EduNova pe http://localhost:'+(process.env.PORT||3000)));
