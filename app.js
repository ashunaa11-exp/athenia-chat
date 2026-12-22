// ATHENIA Chat standalone - Node.js bawaan saja, tanpa dependency.
// Deploy serv00: taruh app.js + package.json di folder public_nodejs.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.SERVER_PORT || process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const MAX_BODY = 8 * 1024 * 1024; // 8 MB (foto/voice base64)

let db = { users: [], sessions: {}, chats: [], messages: [], statuses: [] };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))); } catch (e) {}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), err => { if (!err) fs.rename(tmp, DATA_FILE, () => {}); });
  }, 150);
}
const typing = {}; // chatId -> { userId: timestamp }
const uid = () => crypto.randomBytes(9).toString('hex');
const now = () => Date.now();
function hashPass(pass, salt) { return crypto.scryptSync(pass, salt, 64).toString('hex'); }
function pubUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, name: u.name, avatar: u.avatar || '', bio: u.bio || '',
    online: now() - (u.lastSeen || 0) < 20000, lastSeen: u.lastSeen || 0 };
}
function send(res, code, obj, headers) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': typeof obj === 'string' ? 'text/html; charset=utf-8' : 'application/json' }, headers || {}));
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(new Error('Terlalu besar')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch (e) { resolve({}); } });
    req.on('error', reject);
  });
}
function authUser(req) {
  const cookie = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('athenia_token='));
  const token = (req.headers.authorization || '').replace('Bearer ', '') || (cookie ? cookie.split('=')[1] : '');
  const userId = db.sessions[token];
  const u = db.users.find(x => x.id === userId);
  if (u) { u.lastSeen = now(); }
  return u || null;
}
function myChats(userId) { return db.chats.filter(c => c.members.includes(userId)); }
function chatView(c, userId) {
  const msgs = db.messages.filter(m => m.chatId === c.id);
  const last = msgs[msgs.length - 1] || null;
  return { id: c.id, type: c.type, members: c.members, name: c.name || '', desc: c.desc || '', photo: c.photo || '',
    createdBy: c.createdBy, pinned: (c.pinnedBy || []).includes(userId), archived: (c.archivedBy || []).includes(userId),
    unread: msgs.filter(m => m.from !== userId && !(m.readBy || []).includes(userId) && !m.deleted).length,
    lastTs: last ? last.ts : c.createdAt, messages: msgs };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/' || p === '/index.html') return send(res, 200, PAGE);
    if (!p.startsWith('/api/')) return send(res, 404, { error: 'Tidak ditemukan' });
    const body = req.method === 'POST' ? await readBody(req) : {};

    if (p === '/api/tempmail/inbox' || p === '/api/tempmail/mail') {
      const cors = { 'Access-Control-Allow-Origin': '*' };
      const domains = ["mailto.plus","fexpost.com","fexbox.org","mailbox.in.ua","rover.info","fextemp.com","any.pink","merepost.com"];
      const email = String(url.searchParams.get('email') || '').trim().toLowerCase();
      const m = email.match(/^([a-z0-9][a-z0-9._-]{1,60})@([a-z0-9.-]+)$/);
      if (!m || !domains.includes(m[2])) return send(res, 400, { ok: false, error: 'Alamat email tidak valid atau domain tidak didukung.' }, cors);
      const id = String(url.searchParams.get('id') || '');
      if (p.endsWith('/mail') && !/^\d{1,20}$/.test(id)) return send(res, 400, { ok: false, error: 'ID pesan tidak valid.' }, cors);
      const target = p.endsWith('/mail')
        ? 'https://tempmail.plus/api/mails/' + id + '?email=' + encodeURIComponent(email) + '&epin='
        : 'https://tempmail.plus/api/mails?email=' + encodeURIComponent(email) + '&first_id=0&epin=';
      const r = await fetch(target, { headers: { 'User-Agent': 'Mozilla/5.0', 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json', 'Referer': 'https://tempmail.plus/' } });
      const data = await r.json().catch(() => null);
      if (data && data.result === false && /pin/i.test(JSON.stringify(data))) return send(res, 423, { ok: false, error: 'Inbox terkunci PIN.' }, cors);
      if (!data || data.result === false) return send(res, 502, { ok: false, error: 'Penyedia temp mail tidak menjawab dengan benar.' }, cors);
      if (p.endsWith('/mail')) return send(res, 200, { ok: true, id, subject: data.subject || '(tanpa subjek)', from: data.from_mail || data.from || '', date: data.date || data.time || '', text: data.text || '', html: data.html || '' }, cors);
      const mails = (Array.isArray(data.mail_list) ? data.mail_list : []).map(x => ({ id: String(x.mail_id), subject: x.subject || '(tanpa subjek)', from: x.from_mail || x.from || '', time: x.time || x.date || '' }));
      return send(res, 200, { ok: true, email, count: mails.length, mails }, cors);
    }
    if (p === '/api/register' && req.method === 'POST') {
      const username = String(body.username || '').trim().toLowerCase();
      const pass = String(body.password || '');
      if (!/^[a-z0-9_.]{3,24}$/.test(username)) return send(res, 400, { error: 'Username 3-24 karakter, huruf kecil, angka, titik, atau garis bawah' });
      if (pass.length < 6) return send(res, 400, { error: 'Password minimal 6 karakter' });
      if (db.users.some(u => u.username === username)) return send(res, 400, { error: 'Username sudah dipakai' });
      const salt = crypto.randomBytes(16).toString('hex');
      const user = { id: uid(), username, name: String(body.name || username).slice(0, 40), salt, passHash: hashPass(pass, salt), avatar: '', bio: '', lastSeen: now(), createdAt: now() };
      db.users.push(user);
      const token = crypto.randomBytes(32).toString('hex');
      db.sessions[token] = user.id; save();
      return send(res, 200, { token, me: pubUser(user) }, { 'Set-Cookie': 'athenia_token=' + token + '; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax' });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const username = String(body.username || '').trim().toLowerCase();
      const user = db.users.find(u => u.username === username);
      if (!user || hashPass(String(body.password || ''), user.salt) !== user.passHash)
        return send(res, 401, { error: 'Username atau password salah' });
      const token = crypto.randomBytes(32).toString('hex');
      db.sessions[token] = user.id; user.lastSeen = now(); save();
      return send(res, 200, { token, me: pubUser(user) }, { 'Set-Cookie': 'athenia_token=' + token + '; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax' });
    }

    const me = authUser(req);
    if (!me) return send(res, 401, { error: 'Belum login' });

    if (p === '/api/logout') {
      const cookie = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('athenia_token='));
      if (cookie) delete db.sessions[cookie.split('=')[1]];
      save();
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'athenia_token=; Path=/; Max-Age=0' });
    }
    if (p === '/api/state') {
      db.statuses = db.statuses.filter(s => now() - s.ts < 24 * 3600 * 1000);
      const chats = myChats(me.id).map(c => chatView(c, me.id)).sort((a, b) => (b.pinned - a.pinned) || (b.lastTs - a.lastTs));
      const typingOut = {};
      for (const c of chats) {
        const t = typing[c.id] || {};
        typingOut[c.id] = Object.keys(t).filter(id => id !== me.id && now() - t[id] < 4000);
      }
      return send(res, 200, { me: pubUser(me), users: db.users.map(pubUser), chats,
        statuses: db.statuses.slice().sort((a, b) => b.ts - a.ts), typing: typingOut });
    }
    if (p === '/api/search-user') {
      const q = (url.searchParams.get('q') || '').replace('@', '').toLowerCase();
      return send(res, 200, { users: db.users.filter(u => u.id !== me.id && u.username.includes(q)).slice(0, 20).map(pubUser) });
    }
    if (p === '/api/profile' && req.method === 'POST') {
      if (body.name !== undefined) me.name = String(body.name).slice(0, 40) || me.username;
      if (body.bio !== undefined) me.bio = String(body.bio).slice(0, 120);
      if (body.avatar !== undefined) me.avatar = String(body.avatar).slice(0, 1500000);
      save(); return send(res, 200, { me: pubUser(me) });
    }
    if (p === '/api/chat/dm' && req.method === 'POST') {
      const other = db.users.find(u => u.username === String(body.username || '').replace('@', '').toLowerCase());
      if (!other) return send(res, 404, { error: 'Pengguna tidak ditemukan' });
      if (other.id === me.id) return send(res, 400, { error: 'Tidak bisa chat dengan diri sendiri' });
      let chat = db.chats.find(c => c.type === 'dm' && c.members.includes(me.id) && c.members.includes(other.id));
      if (!chat) { chat = { id: uid(), type: 'dm', members: [me.id, other.id], createdBy: me.id, createdAt: now(), pinnedBy: [], archivedBy: [] }; db.chats.push(chat); save(); }
      return send(res, 200, { chat: chatView(chat, me.id) });
    }
    if (p === '/api/chat/group' && req.method === 'POST') {
      const members = [...new Set([me.id, ...(body.members || [])])].filter(id => db.users.some(u => u.id === id));
      if (!String(body.name || '').trim()) return send(res, 400, { error: 'Nama grup wajib diisi' });
      const chat = { id: uid(), type: 'group', members, name: String(body.name).slice(0, 60), desc: String(body.desc || '').slice(0, 200),
        photo: String(body.photo || '').slice(0, 1500000), createdBy: me.id, createdAt: now(), pinnedBy: [], archivedBy: [] };
      db.chats.push(chat); save();
      return send(res, 200, { chat: chatView(chat, me.id) });
    }
    if (p === '/api/status' && req.method === 'POST') {
      if (!body.text && !body.photo) return send(res, 400, { error: 'Status kosong' });
      const s = { id: uid(), userId: me.id, text: String(body.text || '').slice(0, 300), photo: String(body.photo || '').slice(0, 3000000), ts: now(), viewers: [] };
      db.statuses.push(s); save();
      return send(res, 200, { status: s });
    }
    if (p === '/api/typing' && req.method === 'POST') {
      if (!typing[body.chatId]) typing[body.chatId] = {};
      typing[body.chatId][me.id] = now();
      return send(res, 200, { ok: true });
    }

    const mChat = p.match(/^\/api\/chat\/([\w-]+)\/(message|read|pin|archive|update)$/);
    if (mChat && req.method === 'POST') {
      const chat = db.chats.find(c => c.id === mChat[1] && c.members.includes(me.id));
      if (!chat) return send(res, 404, { error: 'Chat tidak ditemukan' });
      const act = mChat[2];
      if (act === 'message') {
        if (!body.text && !body.photo && !body.voice) return send(res, 400, { error: 'Pesan kosong' });
        const msg = { id: uid(), chatId: chat.id, from: me.id, text: String(body.text || '').slice(0, 4000),
          photo: String(body.photo || '').slice(0, 4000000), voice: String(body.voice || '').slice(0, 4000000),
          dur: Number(body.dur || 0), ts: now(), readBy: [me.id], edited: false, deleted: false,
          reactions: {}, replyTo: body.replyTo || null, forwarded: !!body.forwarded, starredBy: [] };
        db.messages.push(msg); save();
        return send(res, 200, { message: msg });
      }
      if (act === 'read') { db.messages.forEach(m => { if (m.chatId === chat.id && !m.readBy.includes(me.id)) m.readBy.push(me.id); }); save(); return send(res, 200, { ok: true }); }
      if (act === 'pin') { chat.pinnedBy = chat.pinnedBy || []; const i = chat.pinnedBy.indexOf(me.id); i >= 0 ? chat.pinnedBy.splice(i, 1) : chat.pinnedBy.push(me.id); save(); return send(res, 200, { ok: true }); }
      if (act === 'archive') { chat.archivedBy = chat.archivedBy || []; const i = chat.archivedBy.indexOf(me.id); i >= 0 ? chat.archivedBy.splice(i, 1) : chat.archivedBy.push(me.id); save(); return send(res, 200, { ok: true }); }
      if (act === 'update') {
        if (chat.type !== 'group') return send(res, 400, { error: 'Bukan grup' });
        if (body.name !== undefined) chat.name = String(body.name).slice(0, 60);
        if (body.desc !== undefined) chat.desc = String(body.desc).slice(0, 200);
        if (body.photo !== undefined) chat.photo = String(body.photo).slice(0, 1500000);
        if (body.addMember) { const u = db.users.find(x => x.username === String(body.addMember).replace('@', '').toLowerCase()); if (u && !chat.members.includes(u.id)) chat.members.push(u.id); }
        save(); return send(res, 200, { chat: chatView(chat, me.id) });
      }
    }
    const mMsg = p.match(/^\/api\/message\/([\w-]+)\/(react|edit|delete|star|forward)$/);
    if (mMsg && req.method === 'POST') {
      const msg = db.messages.find(m => m.id === mMsg[1]);
      if (!msg) return send(res, 404, { error: 'Pesan tidak ditemukan' });
      const chat = db.chats.find(c => c.id === msg.chatId && c.members.includes(me.id));
      if (!chat) return send(res, 403, { error: 'Tidak punya akses' });
      const act = mMsg[2];
      if (act === 'react') {
        const e = String(body.emoji || '').slice(0, 8); if (!e) return send(res, 400, { error: 'Emoji kosong' });
        msg.reactions = msg.reactions || {}; msg.reactions[e] = msg.reactions[e] || [];
        const i = msg.reactions[e].indexOf(me.id); i >= 0 ? msg.reactions[e].splice(i, 1) : msg.reactions[e].push(me.id);
        if (!msg.reactions[e].length) delete msg.reactions[e];
      }
      if (act === 'edit') { if (msg.from !== me.id) return send(res, 403, { error: 'Bukan pesanmu' }); msg.text = String(body.text || '').slice(0, 4000); msg.edited = true; }
      if (act === 'delete') { if (msg.from !== me.id) return send(res, 403, { error: 'Bukan pesanmu' }); msg.deleted = true; msg.text = ''; msg.photo = ''; msg.voice = ''; }
      if (act === 'star') { msg.starredBy = msg.starredBy || []; const i = msg.starredBy.indexOf(me.id); i >= 0 ? msg.starredBy.splice(i, 1) : msg.starredBy.push(me.id); }
      if (act === 'forward') {
        const target = db.chats.find(c => c.id === body.toChat && c.members.includes(me.id));
        if (!target) return send(res, 404, { error: 'Chat tujuan tidak ditemukan' });
        db.messages.push({ id: uid(), chatId: target.id, from: me.id, text: msg.text, photo: msg.photo, voice: msg.voice, dur: msg.dur,
          ts: now(), readBy: [me.id], edited: false, deleted: false, reactions: {}, replyTo: null, forwarded: true, starredBy: [] });
      }
      save(); return send(res, 200, { ok: true });
    }
    const mStatus = p.match(/^\/api\/status\/([\w-]+)\/view$/);
    if (mStatus && req.method === 'POST') {
      const s = db.statuses.find(x => x.id === mStatus[1]);
      if (s && s.userId !== me.id && !s.viewers.includes(me.id)) { s.viewers.push(me.id); save(); }
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'Tidak ditemukan' });
  } catch (e) {
    return send(res, 500, { error: String(e.message || e) });
  }
});
server.listen(PORT, () => console.log('ATHENIA Chat jalan di port ' + PORT));

const PAGE = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>ATHENIA Chat</title><style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}body{margin:0;font-family:-apple-system,system-ui,Segoe UI,Roboto,sans-serif;color:#111;background:#fff;
background-image:linear-gradient(#f0f0f0 1px,transparent 1px),linear-gradient(90deg,#f0f0f0 1px,transparent 1px);background-size:28px 28px}
#splash{position:fixed;inset:0;background:#fff;z-index:99;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;transition:opacity .5s}
#splash h1{letter-spacing:.35em;font-size:26px;margin:0}.bar{width:150px;height:4px;background:#eee;border-radius:99px;overflow:hidden}
.bar i{display:block;height:100%;width:40%;background:#111;border-radius:99px;animation:load 1s infinite alternate}
@keyframes load{from{transform:translateX(-60%)}to{transform:translateX(220%)}}
.wrap{max-width:560px;margin:0 auto;padding:18px 16px 110px}
h2{margin:6px 0 14px}.card{background:#fff;border:1px solid #e7e7e7;border-radius:20px;padding:16px;box-shadow:0 8px 30px rgba(0,0,0,.05)}
input,textarea{width:100%;padding:13px 15px;border:1px solid #e2e2e2;border-radius:14px;font-size:15px;margin:6px 0;background:#fff;outline:none}
input:focus,textarea:focus{border-color:#111}
.btn{background:#111;color:#fff;border:0;border-radius:99px;padding:13px 20px;font-size:15px;font-weight:600;cursor:pointer;width:100%}
.btn:active{transform:scale(.98)}.btn2{background:#f2f2f2;color:#111}
.pill{display:inline-block;padding:7px 14px;border-radius:99px;background:#f2f2f2;font-size:13px;cursor:pointer;border:0}
.pill.on{background:#111;color:#fff}
.row{display:flex;align-items:center;gap:12px;padding:12px 8px;border-bottom:1px solid #f2f2f2;cursor:pointer;border-radius:14px}
.row:active{background:#f7f7f7}.av{width:50px;height:50px;border-radius:50%;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;flex:none;object-fit:cover;font-size:18px}
.grow{flex:1;min-width:0}.nm{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sub{color:#888;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.badge{background:#111;color:#fff;border-radius:99px;min-width:21px;height:21px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;padding:0 6px}
.dot{width:11px;height:11px;border-radius:50%;background:#22c55e;border:2px solid #fff;margin-left:-16px;margin-top:36px;flex:none}
nav{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom));display:flex;gap:4px;padding:7px;border-radius:99px;
background:rgba(255,255,255,.65);backdrop-filter:blur(18px) saturate(1.6);-webkit-backdrop-filter:blur(18px) saturate(1.6);
border:1px solid rgba(255,255,255,.8);box-shadow:0 12px 36px rgba(0,0,0,.16),inset 0 1px 0 #fff;z-index:50}
nav button{border:0;background:transparent;padding:10px 17px;border-radius:99px;font-size:14px;font-weight:600;color:#555;cursor:pointer;position:relative}
nav button.on{background:#111;color:#fff;box-shadow:0 6px 16px rgba(0,0,0,.25)}
#room{position:fixed;inset:0;background:#fff;z-index:60;display:none;flex-direction:column;max-width:560px;margin:0 auto}
.rhead{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid #eee;background:rgba(255,255,255,.85);backdrop-filter:blur(14px)}
.iconbtn{border:0;background:#f2f2f2;width:38px;height:38px;border-radius:50%;font-size:17px;cursor:pointer;flex:none}
#msgs{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:5px;
background-image:linear-gradient(#f4f4f4 1px,transparent 1px),linear-gradient(90deg,#f4f4f4 1px,transparent 1px);background-size:28px 28px}
.bub{max-width:78%;padding:9px 13px;border-radius:19px;background:#f1f1f1;align-self:flex-start;word-break:break-word;font-size:15px;line-height:1.4;position:relative}
.bub.me{background:#111;color:#fff;align-self:flex-end;border-bottom-right-radius:6px}
.bub:not(.me){border-bottom-left-radius:6px}.bub img{max-width:100%;border-radius:13px;display:block}
.meta{font-size:11px;opacity:.55;margin-top:3px;text-align:right}.sender{font-size:12px;font-weight:700;margin-bottom:2px}
.reacts{font-size:13px;margin-top:4px}.replybox{font-size:12px;opacity:.75;border-left:3px solid #bbb;padding-left:8px;margin-bottom:5px}
.composer{display:flex;gap:8px;padding:10px 12px calc(10px + env(safe-area-inset-bottom));border-top:1px solid #eee;align-items:flex-end;background:#fff}
.composer textarea{margin:0;border-radius:22px;resize:none;max-height:110px}
.send{background:#111;color:#fff;border:0;width:46px;height:46px;border-radius:50%;font-size:19px;cursor:pointer;flex:none}
.send.rec{background:#dc2626;animation:pulse 1s infinite}@keyframes pulse{50%{transform:scale(1.12)}}
.sheet{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:80;display:none;align-items:flex-end;justify-content:center}
.sheet .inner{background:#fff;width:100%;max-width:560px;border-radius:24px 24px 0 0;padding:20px;max-height:86vh;overflow:auto}
.menuitem{display:block;width:100%;text-align:left;background:none;border:0;padding:14px 6px;font-size:16px;border-bottom:1px solid #f2f2f2;cursor:pointer}
.err{color:#dc2626;font-size:14px;min-height:20px}.muted{color:#888;font-size:13px}
.strow{display:flex;gap:14px;overflow-x:auto;padding:6px 2px}.stitem{text-align:center;font-size:12px;cursor:pointer;flex:none;width:66px}
.ring{width:62px;height:62px;border-radius:50%;padding:3px;border:3px solid #111;margin:0 auto 5px}
.ring.seen{border-color:#ddd}.ring img,.ring .av{width:100%;height:100%}
#viewer{position:fixed;inset:0;background:#000;z-index:90;display:none;flex-direction:column;color:#fff}
#viewer .vbody{flex:1;display:flex;align-items:center;justify-content:center;padding:18px;text-align:center;font-size:21px}
#viewer img{max-width:100%;max-height:100%;border-radius:14px}
a{color:inherit;text-decoration:underline}.bub.me a{color:#fff}
.filters{display:flex;gap:7px;margin:10px 0;flex-wrap:wrap}
.fab{position:fixed;right:max(18px,calc(50% - 262px));bottom:96px;background:#111;color:#fff;border:0;border-radius:99px;padding:14px 20px;font-weight:700;box-shadow:0 12px 28px rgba(0,0,0,.25);cursor:pointer;z-index:40}
</style></head><body>
<div id="splash"><h1>ATHENIA</h1><div class="bar"><i></i></div><div class="muted">Chat</div></div>
<div id="app" class="wrap"></div>
<div id="room"></div>
<div class="sheet" id="sheet"><div class="inner" id="sheetInner"></div></div>
<div id="viewer"></div>
<input type="file" id="filePick" accept="image/*" style="display:none">
<script>
var S={me:null,users:[],chats:[],statuses:[],typing:{},tab:'chat',filter:'semua',openChat:null,replyTo:null,searchInChat:false,authMode:'login'};
var drafts={}; try{drafts=JSON.parse(localStorage.getItem('athenia_drafts')||'{}')}catch(e){}
function $(id){return document.getElementById(id)}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function linkify(s){return esc(s)}
function api(path,body){return fetch(path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Gagal');return j})})}
function userById(id){return S.users.filter(function(u){return u.id===id})[0]}
function chatTitle(c){if(c.type==='group')return c.name;var o=userById(c.members.filter(function(m){return m!==S.me.id})[0]);return o?o.name:'Pengguna'}
function chatPhoto(c){if(c.type==='group')return c.photo;var o=userById(c.members.filter(function(m){return m!==S.me.id})[0]);return o?o.avatar:''}
function avatarHtml(photo,name,size){if(photo)return '<img class="av" style="width:'+size+'px;height:'+size+'px" src="'+photo+'">';
 return '<div class="av" style="width:'+size+'px;height:'+size+'px">'+esc((name||'?').charAt(0).toUpperCase())+'</div>'}
function fmtTime(ts){var d=new Date(ts);return ('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2)}
function fmtLast(ts){if(!ts)return'';var m=Math.floor((Date.now()-ts)/60000);if(m<1)return'baru saja';if(m<60)return m+' menit lalu';var h=Math.floor(m/60);if(h<24)return h+' jam lalu';return Math.floor(h/24)+' hari lalu'}
function lastPreview(c){var m=c.messages[c.messages.length-1];if(!m)return'Belum ada pesan';if(m.deleted)return'Pesan dihapus';
 var pre=m.from===S.me.id?'Kamu: ':'';if(m.photo)return pre+'Foto';if(m.voice)return pre+'Pesan suara';return pre+m.text}

function renderAuth(){
 $('app').innerHTML='<div style="text-align:center;margin:36px 0 20px"><h1 style="letter-spacing:.3em;margin:0">ATHENIA</h1><p class="muted">Chat dengan temanmu</p></div>'
 +'<div class="card"><h2>'+(S.authMode==='login'?'Masuk':'Buat akun')+'</h2>'
 +(S.authMode==='register'?'<input id="aName" placeholder="Nama tampilan">':'')
 +'<input id="aUser" placeholder="Username" autocapitalize="none"><input id="aPass" type="password" placeholder="Password">'
 +'<div class="err" id="aErr"></div><button class="btn" onclick="doAuth()">'+(S.authMode==='login'?'Masuk':'Daftar')+'</button>'
 +'<p style="text-align:center" class="muted">'+(S.authMode==='login'?'Belum punya akun? <a href="#" onclick="S.authMode=\\'register\\';renderAuth();return false">Daftar</a>':'Sudah punya akun? <a href="#" onclick="S.authMode=\\'login\\';renderAuth();return false">Masuk</a>')+'</p></div>';
}
function doAuth(){
 var body={username:$('aUser').value,password:$('aPass').value};
 if(S.authMode==='register')body.name=$('aName').value;
 api('/api/'+S.authMode,body).then(function(){return refresh()}).catch(function(e){$('aErr').textContent=e.message});
}
function refresh(){return api('/api/state').then(function(j){S.me=j.me;S.users=j.users;S.chats=j.chats;S.statuses=j.statuses;S.typing=j.typing;render();if(S.openChat)renderRoom(false)}).catch(function(){S.me=null;renderAuth()})}

function navHtml(){
 var unread=S.chats.reduce(function(a,c){return a+c.unread},0);
 var tabs=[['chat','Chat'],['status','Status'],['kontak','Kontak'],['profil','Profil']];
 return '<nav>'+tabs.map(function(t){return '<button class="'+(S.tab===t[0]?'on':'')+'" onclick="S.tab=\\''+t[0]+'\\';render()">'+t[1]
  +(t[0]==='chat'&&unread?' <span class="badge">'+unread+'</span>':'')+'</button>'}).join('')+'</nav>';
}
function render(){
 if(!S.me)return renderAuth();
 if(S.tab==='chat')renderChats();else if(S.tab==='status')renderStatus();
 else if(S.tab==='kontak')renderContacts();else renderProfile();
}
function renderChats(){
 var list=S.chats.filter(function(c){
  if(S.filter==='arsip')return c.archived; if(c.archived)return false;
  if(S.filter==='belum')return c.unread>0; if(S.filter==='grup')return c.type==='group'; return true;});
 var filters=[['semua','Semua'],['belum','Belum dibaca'],['grup','Grup'],['arsip','Arsip']];
 $('app').innerHTML='<h2>Chat</h2><div class="filters">'+filters.map(function(f){
   return '<button class="pill '+(S.filter===f[0]?'on':'')+'" onclick="S.filter=\\''+f[0]+'\\';render()">'+f[1]+'</button>'}).join('')+'</div>'
  +(list.length?list.map(function(c){
    var other=c.type==='dm'?userById(c.members.filter(function(m){return m!==S.me.id})[0]):null;
    var typingNow=(S.typing[c.id]||[]).length;
    return '<div class="row" onclick="openRoom(\\''+c.id+'\\')">'+avatarHtml(chatPhoto(c),chatTitle(c),50)
     +(other&&other.online?'<span class="dot"></span>':'')
     +'<div class="grow"><div class="nm">'+(c.pinned?'[Pin] ':'')+esc(chatTitle(c))+'</div>'
     +'<div class="sub">'+(typingNow?'sedang mengetik...':esc(lastPreview(c)))+'</div></div>'
     +'<div style="text-align:right"><div class="muted">'+fmtTime(c.lastTs)+'</div>'
     +(c.unread?'<span class="badge">'+c.unread+'</span>':'')+'</div></div>'}).join('')
   :'<div class="card" style="text-align:center"><p>Belum ada chat.</p><p class="muted">Cari teman di tab Kontak, atau buat grup.</p></div>')
  +'<button class="fab" onclick="newGroupSheet()">+ Grup</button>'+navHtml();
}
function renderStatus(){
 var mine=S.statuses.filter(function(s){return s.userId===S.me.id});
 var others={};S.statuses.forEach(function(s){if(s.userId!==S.me.id){others[s.userId]=others[s.userId]||[];others[s.userId].push(s)}});
 var html='<h2>Status</h2><div class="strow"><div class="stitem" onclick="addStatusSheet()"><div class="ring">'
  +avatarHtml(S.me.avatar,S.me.name,56)+'</div>Statusku<br><span class="muted">'+(mine.length?mine.length+' status':'Tambah')+'</span></div>';
 Object.keys(others).forEach(function(uid){var u=userById(uid);if(!u)return;
  var seen=others[uid].every(function(s){return s.viewers.indexOf(S.me.id)>=0});
  html+='<div class="stitem" onclick="viewStatus(\\''+uid+'\\')"><div class="ring '+(seen?'seen':'')+'">'+avatarHtml(u.avatar,u.name,56)+'</div>'+esc(u.name)+'</div>';});
 html+='</div>';
 if(mine.length)html+='<div class="card"><b>Statusku</b>'+mine.map(function(s){
   return '<div class="row" style="cursor:default">'+(s.photo?'<img class="av" src="'+s.photo+'">':'<div class="av">T</div>')
   +'<div class="grow"><div class="nm">'+esc(s.text||'Foto')+'</div><div class="sub">'+fmtLast(s.ts)+' - dilihat '+s.viewers.length+' orang</div></div></div>'}).join('')+'</div>';
 $('app').innerHTML=html+navHtml();
}
function renderContacts(){
 $('app').innerHTML='<h2>Kontak</h2><input id="qUser" placeholder="Cari @username" autocapitalize="none" oninput="searchUser(this.value)">'
  +'<div id="qRes"><p class="muted">Ketik username temanmu untuk mulai chat.</p></div>'
  +'<h3>Semua pengguna</h3>'+S.users.filter(function(u){return u.id!==S.me.id}).map(function(u){
    return '<div class="row" onclick="startDm(\\''+u.username+'\\')">'+avatarHtml(u.avatar,u.name,50)
    +(u.online?'<span class="dot"></span>':'')
    +'<div class="grow"><div class="nm">'+esc(u.name)+'</div><div class="sub">@'+esc(u.username)+(u.online?' - online':' - '+fmtLast(u.lastSeen))+'</div></div></div>'}).join('')
  +navHtml();
}
function searchUser(q){
 if(!q.trim()){$('qRes').innerHTML='';return}
 api('/api/search-user?q='+encodeURIComponent(q)).then(function(j){
  $('qRes').innerHTML=j.users.length?j.users.map(function(u){
   return '<div class="row" onclick="startDm(\\''+u.username+'\\')">'+avatarHtml(u.avatar,u.name,50)
   +'<div class="grow"><div class="nm">'+esc(u.name)+'</div><div class="sub">@'+esc(u.username)+'</div></div></div>'}).join('')
   :'<p class="muted">Tidak ditemukan.</p>';});
}
function startDm(username){api('/api/chat/dm',{username:username}).then(function(j){return refresh().then(function(){openRoom(j.chat.id)})}).catch(function(e){alert(e.message)})}
function renderProfile(){
 $('app').innerHTML='<h2>Profil</h2><div class="card" style="text-align:center">'
  +'<div onclick="pickPhoto(function(d){api(\\'/api/profile\\',{avatar:d}).then(refresh)})" style="cursor:pointer;display:inline-block">'
  +avatarHtml(S.me.avatar,S.me.name,96)+'</div><p class="muted">Ketuk foto untuk ganti foto profil</p>'
  +(S.me.avatar?'<button class="pill" onclick="api(\\'/api/profile\\',{avatar:\\'\\'}).then(refresh)">Hapus foto</button>':'')
  +'<input id="pName" value="'+esc(S.me.name)+'" placeholder="Nama"><input id="pBio" value="'+esc(S.me.bio)+'" placeholder="Bio">'
  +'<p class="muted">@'+esc(S.me.username)+'</p>'
  +'<button class="btn" onclick="saveProfile()">Simpan</button>'
  +'<button class="btn btn2" style="margin-top:10px" onclick="starredSheet()">Pesan berbintang</button>'
  +'<button class="btn btn2" style="margin-top:10px;color:#dc2626" onclick="api(\\'/api/logout\\',{}).then(function(){location.reload()})">Keluar</button></div>'+navHtml();
}
function saveProfile(){api('/api/profile',{name:$('pName').value,bio:$('pBio').value}).then(refresh)}
function starredSheet(){
 var items=[];S.chats.forEach(function(c){c.messages.forEach(function(m){if((m.starredBy||[]).indexOf(S.me.id)>=0&&!m.deleted)items.push({c:c,m:m})})});
 showSheet('<h3>Pesan berbintang</h3>'+(items.length?items.map(function(x){
   return '<div class="row" onclick="closeSheet();openRoom(\\''+x.c.id+'\\')"><div class="grow"><div class="nm">'+esc(chatTitle(x.c))+'</div><div class="sub">'+esc(x.m.text||(x.m.photo?'Foto':'Pesan suara'))+'</div></div></div>'}).join('')
  :'<p class="muted">Belum ada pesan berbintang. Tekan lama pesan lalu pilih Bintang.</p>'));
}
function showSheet(html){$('sheetInner').innerHTML=html;$('sheet').style.display='flex'}
function closeSheet(){$('sheet').style.display='none'}
$('sheet').addEventListener('click',function(e){if(e.target.id==='sheet')closeSheet()});

function pickPhoto(cb,maxDim){
 var inp=$('filePick');inp.value='';
 inp.onchange=function(){var f=inp.files[0];if(!f)return;
  if(f.size>6*1024*1024){alert('Foto terlalu besar, maksimal 6 MB');return}
  var img=new Image();img.onload=function(){
   var scale=Math.min(1,(maxDim||900)/Math.max(img.width,img.height));
   var cv=document.createElement('canvas');cv.width=Math.round(img.width*scale);cv.height=Math.round(img.height*scale);
   cv.getContext('2d').drawImage(img,0,0,cv.width,cv.height);
   cb(cv.toDataURL('image/jpeg',0.82));URL.revokeObjectURL(img.src);};
  img.src=URL.createObjectURL(f);};
 inp.click();
}
function newGroupSheet(){
 var others=S.users.filter(function(u){return u.id!==S.me.id});
 showSheet('<h3>Grup baru</h3><input id="gName" placeholder="Nama grup"><input id="gDesc" placeholder="Deskripsi (opsional)">'
  +'<p class="muted">Pilih anggota:</p>'+others.map(function(u){
    return '<label class="row" style="cursor:pointer"><input type="checkbox" class="gMem" value="'+u.id+'" style="width:auto">'
    +avatarHtml(u.avatar,u.name,40)+'<div class="grow"><div class="nm">'+esc(u.name)+'</div><div class="sub">@'+esc(u.username)+'</div></div></label>'}).join('')
  +'<button class="btn" onclick="createGroup()">Buat grup</button>');
}
function createGroup(){
 var members=[].map.call(document.querySelectorAll('.gMem:checked'),function(x){return x.value});
 api('/api/chat/group',{name:$('gName').value,desc:$('gDesc').value,members:members})
  .then(function(j){closeSheet();return refresh().then(function(){openRoom(j.chat.id)})}).catch(function(e){alert(e.message)});
}
function addStatusSheet(){
 showSheet('<h3>Status baru</h3><textarea id="stText" placeholder="Tulis status..." rows="3"></textarea>'
  +'<button class="btn" onclick="postStatus()">Kirim status teks</button>'
  +'<button class="btn btn2" style="margin-top:10px" onclick="pickPhoto(function(d){api(\\'/api/status\\',{text:document.getElementById(\\'stText\\').value,photo:d}).then(function(){closeSheet();refresh()})},1080)">Kirim status foto</button>'
  +'<p class="muted">Status hilang setelah 24 jam.</p>');
}
function postStatus(){api('/api/status',{text:$('stText').value}).then(function(){closeSheet();refresh()}).catch(function(e){alert(e.message)})}
var viewList=[],viewIdx=0;
function viewStatus(uid){viewList=S.statuses.filter(function(s){return s.userId===uid}).sort(function(a,b){return a.ts-b.ts});viewIdx=0;showViewer()}
function showViewer(){
 var s=viewList[viewIdx];if(!s){$('viewer').style.display='none';refresh();return}
 var u=userById(s.userId);
 api('/api/status/'+s.id+'/view',{});
 $('viewer').innerHTML='<div style="display:flex;align-items:center;gap:10px;padding:14px">'+avatarHtml(u?u.avatar:'',u?u.name:'',40)
  +'<div class="grow"><b>'+esc(u?u.name:'')+'</b><div style="opacity:.7;font-size:13px">'+fmtLast(s.ts)+'</div></div>'
  +'<button class="iconbtn" onclick="document.getElementById(\\'viewer\\').style.display=\\'none\\';refresh()">x</button></div>'
  +'<div class="vbody" onclick="viewIdx++;showViewer()">'+(s.photo?'<img src="'+s.photo+'">':'<div>'+esc(s.text)+'</div>')+'</div>'
  +(s.text&&s.photo?'<div style="text-align:center;padding:8px">'+esc(s.text)+'</div>':'')
  +'<div style="display:flex;gap:8px;padding:14px"><input id="stReply" placeholder="Balas status..." style="margin:0">'
  +'<button class="send" onclick="replyStatus(\\''+(u?u.username:'')+'\\')">></button></div>';
 $('viewer').style.display='flex';
}
function replyStatus(username){
 var text=$('stReply').value.trim();if(!text)return;
 api('/api/chat/dm',{username:username}).then(function(j){
  return api('/api/chat/'+j.chat.id+'/message',{text:'Membalas status: '+text}).then(function(){
   $('viewer').style.display='none';return refresh().then(function(){openRoom(j.chat.id)})});});
}

function openRoom(chatId){S.openChat=chatId;S.replyTo=null;api('/api/chat/'+chatId+'/read',{});renderRoom(true)}
function closeRoom(){S.openChat=null;$('room').style.display='none';refresh()}
function curChat(){return S.chats.filter(function(c){return c.id===S.openChat})[0]}
function renderRoom(scroll){
 var c=curChat();if(!c){$('room').style.display='none';return}
 var other=c.type==='dm'?userById(c.members.filter(function(m){return m!==S.me.id})[0]):null;
 var typingNow=(S.typing[c.id]||[]).map(function(id){var u=userById(id);return u?u.name:''}).filter(Boolean);
 var sub=c.type==='group'?c.members.length+' anggota':(other?(other.online?'online':'terakhir dilihat '+fmtLast(other.lastSeen)):'');
 if(typingNow.length)sub=typingNow.join(', ')+' sedang mengetik...';
 var msgsEl=$('msgs');var wasBottom=!msgsEl||msgsEl.scrollHeight-msgsEl.scrollTop-msgsEl.clientHeight<120;
 var draftEl=$('composerText');var draftVal=draftEl?draftEl.value:(drafts[c.id]||'');
 var html='<div class="rhead"><button class="iconbtn" onclick="closeRoom()">&lt;</button>'
  +'<div onclick="chatInfoSheet()" style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;cursor:pointer">'
  +avatarHtml(chatPhoto(c),chatTitle(c),42)
  +'<div class="grow"><div class="nm">'+esc(chatTitle(c))+'</div><div class="sub">'+esc(sub)+'</div></div></div>'
  +'<button class="iconbtn" onclick="toggleSearchInChat()">Q</button>'
  +'<button class="iconbtn" onclick="chatMenuSheet()">...</button></div>';
 if(S.searchInChat)html+='<div style="padding:8px 12px;border-bottom:1px solid #eee"><input id="inChatQ" placeholder="Cari kata di chat ini" oninput="filterMsgs(this.value)" style="margin:0"></div>';
 html+='<div id="msgs">'+c.messages.map(function(m){return msgHtml(c,m)}).join('')+'</div>';
 if(S.replyTo){var rm=c.messages.filter(function(m){return m.id===S.replyTo})[0];
  html+='<div style="padding:8px 14px;background:#f7f7f7;font-size:13px;display:flex;gap:8px"><div class="grow">Membalas: '+esc(rm?(rm.text||'media'):'')+'</div><a href="#" onclick="S.replyTo=null;renderRoom(false);return false">Batal</a></div>';}
 html+='<div class="composer"><button class="iconbtn" onclick="attachSheet()">+</button>'
  +'<textarea id="composerText" rows="1" placeholder="Ketik pesan" oninput="onTyping(this)">'+esc(draftVal)+'</textarea>'
  +'<button class="send" id="micBtn" onclick="toggleRecord()">Mic</button>'
  +'<button class="send" onclick="sendMsg()">></button></div>';
 $('room').innerHTML=html;$('room').style.display='flex';
 var el=$('msgs');if(scroll||wasBottom)el.scrollTop=el.scrollHeight;
}
function msgHtml(c,m){
 var mine=m.from===S.me.id;var sender=userById(m.from);
 var reply=m.replyTo?c.messages.filter(function(x){return x.id===m.replyTo})[0]:null;
 var readTick='';if(mine){var others=c.members.filter(function(x){return x!==S.me.id});
  var allRead=others.length&&others.every(function(id){return (m.readBy||[]).indexOf(id)>=0});
  readTick=allRead?' <span style="color:#38bdf8">VV</span>':' V';}
 var reacts=Object.keys(m.reactions||{}).map(function(e){return e+' '+(m.reactions[e].length>1?m.reactions[e].length:'')}).join(' ');
 return '<div class="bub '+(mine?'me':'')+'" data-text="'+esc((m.text||'').toLowerCase())+'" oncontextmenu="msgMenu(\\''+m.id+'\\');return false" ondblclick="msgMenu(\\''+m.id+'\\')">'
  +(c.type==='group'&&!mine?'<div class="sender">'+esc(sender?sender.name:'')+'</div>':'')
  +(m.forwarded?'<div class="replybox">Diteruskan</div>':'')
  +(reply?'<div class="replybox">'+esc(reply.text||'media')+'</div>':'')
  +(m.deleted?'<i style="opacity:.6">Pesan dihapus</i>'
    :(m.photo?'<img src="'+m.photo+'">':'')+(m.voice?'<audio controls src="'+m.voice+'" style="max-width:230px"></audio>':'')
     +(m.text?'<div>'+linkify(m.text)+'</div>':''))
  +(reacts?'<div class="reacts">'+reacts+'</div>':'')
  +'<div class="meta">'+((m.starredBy||[]).indexOf(S.me.id)>=0?'* ':'')+(m.edited?'diedit ':'')+fmtTime(m.ts)+readTick+'</div></div>';
}
function filterMsgs(q){q=q.toLowerCase();[].forEach.call(document.querySelectorAll('#msgs .bub'),function(el){
 el.style.display=!q||el.getAttribute('data-text').indexOf(q)>=0?'':'none'})}
function toggleSearchInChat(){S.searchInChat=!S.searchInChat;renderRoom(false)}
var typingSent=0;
function onTyping(el){
 drafts[S.openChat]=el.value;localStorage.setItem('athenia_drafts',JSON.stringify(drafts));
 if(Date.now()-typingSent>2000){typingSent=Date.now();api('/api/typing',{chatId:S.openChat})}
}
function sendMsg(){
 var el=$('composerText');var text=el.value.trim();if(!text)return;
 el.value='';delete drafts[S.openChat];localStorage.setItem('athenia_drafts',JSON.stringify(drafts));
 var body={text:text};if(S.replyTo)body.replyTo=S.replyTo;S.replyTo=null;
 api('/api/chat/'+S.openChat+'/message',body).then(refresh).catch(function(e){alert(e.message)});
}
function attachSheet(){
 showSheet('<h3>Kirim</h3><button class="menuitem" onclick="closeSheet();pickPhoto(function(d){api(\\'/api/chat/\\'+S.openChat+\\'/message\\',{photo:d}).then(refresh)},1080)">Foto dari galeri</button>'
  +'<button class="menuitem" onclick="closeSheet();emojiSheet()">Emoji</button>');
}
function emojiSheet(){
 var em=['😀','😂','😍','😎','😭','🙏','🔥','❤️','👍','🎉','😴','🤔'];
 showSheet('<h3>Emoji</h3><div style="font-size:34px;display:flex;flex-wrap:wrap;gap:10px">'
  +em.map(function(e){return '<span style="cursor:pointer" onclick="insertEmoji(\\''+e+'\\')">'+e+'</span>'}).join('')+'</div>');
}
function insertEmoji(e){closeSheet();var el=$('composerText');el.value+=e;onTyping(el);el.focus()}
var recorder=null,recChunks=[],recStart=0;
function toggleRecord(){
 if(recorder&&recorder.state==='recording'){recorder.stop();return}
 if(!navigator.mediaDevices||!window.MediaRecorder){alert('Browser ini tidak mendukung rekam suara');return}
 navigator.mediaDevices.getUserMedia({audio:true}).then(function(stream){
  recorder=new MediaRecorder(stream);recChunks=[];recStart=Date.now();
  recorder.ondataavailable=function(e){recChunks.push(e.data)};
  recorder.onstop=function(){
   stream.getTracks().forEach(function(t){t.stop()});
   var blob=new Blob(recChunks,{type:recorder.mimeType||'audio/webm'});
   if(blob.size>2500000){alert('Pesan suara terlalu panjang');renderRoom(false);return}
   var r=new FileReader();r.onload=function(){
    api('/api/chat/'+S.openChat+'/message',{voice:r.result,dur:Math.round((Date.now()-recStart)/1000)}).then(refresh)};
   r.readAsDataURL(blob);};
  recorder.start();var b=$('micBtn');if(b){b.classList.add('rec');b.textContent='Stop'}
 }).catch(function(){alert('Izin mikrofon ditolak')});
}
function msgMenu(id){
 var c=curChat();var m=c.messages.filter(function(x){return x.id===id})[0];if(!m)return;
 var em=['❤️','😂','😮','😢','🙏','🔥'];
 showSheet('<div style="font-size:30px;display:flex;gap:14px;justify-content:center;padding:6px">'
  +em.map(function(e){return '<span style="cursor:pointer" onclick="reactMsg(\\''+id+'\\',\\''+e+'\\')">'+e+'</span>'}).join('')+'</div>'
  +'<button class="menuitem" onclick="S.replyTo=\\''+id+'\\';closeSheet();renderRoom(false)">Balas</button>'
  +'<button class="menuitem" onclick="forwardSheet(\\''+id+'\\')">Teruskan</button>'
  +'<button class="menuitem" onclick="api(\\'/api/message/'+id+'/star\\',{}).then(function(){closeSheet();refresh()})">Bintang</button>'
  +(m.from===S.me.id&&m.text&&!m.deleted?'<button class="menuitem" onclick="editSheet(\\''+id+'\\')">Edit</button>':'')
  +(m.from===S.me.id&&!m.deleted?'<button class="menuitem" style="color:#dc2626" onclick="api(\\'/api/message/'+id+'/delete\\',{}).then(function(){closeSheet();refresh()})">Hapus</button>':''));
}
function reactMsg(id,e){api('/api/message/'+id+'/react',{emoji:e}).then(function(){closeSheet();refresh()})}
function editSheet(id){
 var c=curChat();var m=c.messages.filter(function(x){return x.id===id})[0];
 showSheet('<h3>Edit pesan</h3><textarea id="editText" rows="3">'+esc(m.text)+'</textarea>'
  +'<button class="btn" onclick="api(\\'/api/message/'+id+'/edit\\',{text:document.getElementById(\\'editText\\').value}).then(function(){closeSheet();refresh()})">Simpan</button>');
}
function forwardSheet(id){
 showSheet('<h3>Teruskan ke</h3>'+S.chats.map(function(c){
  return '<div class="row" onclick="api(\\'/api/message/'+id+'/forward\\',{toChat:\\''+c.id+'\\'}).then(function(){closeSheet();refresh()})">'
  +avatarHtml(chatPhoto(c),chatTitle(c),42)+'<div class="grow"><div class="nm">'+esc(chatTitle(c))+'</div></div></div>'}).join(''));
}
function chatMenuSheet(){
 var c=curChat();
 showSheet('<h3>'+esc(chatTitle(c))+'</h3>'
  +'<button class="menuitem" onclick="api(\\'/api/chat/'+c.id+'/pin\\',{}).then(function(){closeSheet();refresh()})">'+(c.pinned?'Lepas pin':'Pin chat')+'</button>'
  +'<button class="menuitem" onclick="api(\\'/api/chat/'+c.id+'/archive\\',{}).then(function(){closeSheet();closeRoom()})">'+(c.archived?'Keluarkan dari arsip':'Arsipkan chat')+'</button>'
  +'<button class="menuitem" onclick="chatInfoSheet()">Info chat</button>');
}
function chatInfoSheet(){
 var c=curChat();
 if(c.type==='dm'){var o=userById(c.members.filter(function(m){return m!==S.me.id})[0]);
  showSheet('<div style="text-align:center">'+avatarHtml(o?o.avatar:'',o?o.name:'',84)
   +'<h3>'+esc(o?o.name:'')+'</h3><p class="muted">@'+esc(o?o.username:'')+'</p><p>'+esc(o?o.bio:'')+'</p>'
   +'<p class="muted">'+(o&&o.online?'online':'terakhir dilihat '+fmtLast(o?o.lastSeen:0))+'</p></div>');return}
 showSheet('<div style="text-align:center"><div onclick="pickPhoto(function(d){api(\\'/api/chat/'+c.id+'/update\\',{photo:d}).then(function(){closeSheet();refresh()})},600)" style="cursor:pointer;display:inline-block">'
  +avatarHtml(c.photo,c.name,84)+'</div><p class="muted">Ketuk untuk ganti foto grup</p></div>'
  +'<input id="giName" value="'+esc(c.name)+'" placeholder="Nama grup"><input id="giDesc" value="'+esc(c.desc)+'" placeholder="Deskripsi">'
  +'<button class="btn" onclick="api(\\'/api/chat/'+c.id+'/update\\',{name:document.getElementById(\\'giName\\').value,desc:document.getElementById(\\'giDesc\\').value}).then(function(){closeSheet();refresh()})">Simpan</button>'
  +'<h4>Anggota ('+c.members.length+')</h4>'+c.members.map(function(id){var u=userById(id);
    return '<div class="row" style="cursor:default">'+avatarHtml(u?u.avatar:'',u?u.name:'',42)
    +'<div class="grow"><div class="nm">'+esc(u?u.name:'')+(id===S.me.id?' (kamu)':'')+'</div><div class="sub">@'+esc(u?u.username:'')+'</div></div></div>'}).join('')
  +'<input id="giAdd" placeholder="Tambah @username" autocapitalize="none">'
  +'<button class="btn btn2" onclick="api(\\'/api/chat/'+c.id+'/update\\',{addMember:document.getElementById(\\'giAdd\\').value}).then(function(){closeSheet();refresh()})">Tambah anggota</button>');
}
document.addEventListener('keydown',function(e){
 if(e.key==='Enter'&&document.activeElement&&document.activeElement.id==='composerText'&&!e.shiftKey){e.preventDefault();sendMsg()}
});
function hideSplash(){var s=$('splash');if(!s)return;s.style.opacity='0';setTimeout(function(){if(s.parentNode)s.remove()},520)}setTimeout(hideSplash,2500);refresh().then(function(){setTimeout(hideSplash,700)}).catch(hideSplash);
setInterval(function(){if(S.me)refresh()},2500);
</script></body></html>`;
