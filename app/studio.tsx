"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

type Member = { member_id: number; username: string; nickname: string; role: string };
type Idol = { idol_number: number; name: string; image_url: string };
type Profile = Idol & { age: number; personality: string; speaking_style: string; world: string; look: string; likes: string[]; catchphrase: string };
type Message = { speaker: "fan" | "idol"; content: string; photo_url: string | null; created_at?: string; failed?: boolean };
type Schedule = { schedule_number: number; title: string; kind: string; starts_at: string };
type Memory = { memory_id: number; content: string; created_at: string };
class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(`/api/${path}`, { cache: "no-store", ...options }); }
  catch { throw new ApiError(0, "서버에 연결할 수 없습니다. 연결 상태를 확인하고 다시 시도해 주세요."); }
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, body?.detail || "요청을 처리하지 못했습니다.");
  return body as T;
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
function media(path: string | null) { return path && /^\/(profiles|photos)\/[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(path) ? `/api/media${path}` : undefined; }
function dateLabel(value: string) { return value.replace("T", " ").slice(0, 16); }

export default function Studio({ managerMode = false }: { managerMode?: boolean }) {
  const [member, setMember] = useState<Member | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [signup, setSignup] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [idols, setIdols] = useState<Idol[]>([]);
  const [selected, setSelected] = useState(4);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [tab, setTab] = useState<"chat" | "schedule" | "memory">("chat");
  const [messages, setMessages] = useState<Message[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [month, setMonth] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const controllerRef = useRef<AbortController | null>(null);

  const report = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 401) {
      setMember(null); setProfile(null);
      setError("로그인이 만료되었습니다. 다시 로그인해 주세요.");
    } else setError(failure instanceof Error ? failure.message : "잠시 후 다시 시도해 주세요.");
  }, []);

  useEffect(() => {
    let active = true;
    api<Member>("members/me").then((value) => { if (active) setMember(value); }).catch((failure) => {
      if (active && (!(failure instanceof ApiError) || failure.status !== 401)) report(failure);
    }).finally(() => { if (active) setInitializing(false); });
    return () => { active = false; };
  }, [report]);

  useEffect(() => {
    if (!member) return;
    let active = true;
    api<{ idols: Idol[] }>("idols").then((data) => {
      if (!active) return;
      setIdols(data.idols);
      if (!data.idols.some((idol) => idol.idol_number === 4) && data.idols[0]) setSelected(data.idols[0].idol_number);
    }).catch(report);
    return () => { active = false; };
  }, [member, report]);

  useEffect(() => {
    if (!member) return;
    let active = true;
    Promise.all([
      api<Profile>(`idols/${selected}`),
      api<{ messages: Message[] }>(`idols/${selected}/messages`),
      api<{ schedules: Schedule[] }>(`idols/${selected}/schedules`),
      api<{ memories: Memory[] }>(`idols/${selected}/memories`),
    ]).then(([idol, history, calendar, memory]) => {
      if (!active) return;
      setProfile(idol); setMessages(history.messages); setSchedules(calendar.schedules); setMemories(memory.memories);
    }).catch(report);
    return () => { active = false; };
  }, [selected, member, report]);

  useEffect(() => {
    if (followRef.current && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, status, tab]);
  useEffect(() => () => controllerRef.current?.abort(), []);

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setAuthBusy(true);
    const data = new FormData(event.currentTarget);
    const credentials = { username: String(data.get("username") || ""), password: String(data.get("password") || "") };
    try {
      if (signup) await api("auth/signup", post({ ...credentials, nickname: String(data.get("nickname") || "") }));
      await api("auth/login", post(credentials));
      setMember(await api<Member>("members/me")); setNotice("");
    } catch (failure) { report(failure); }
    finally { setAuthBusy(false); }
  }

  async function logout() {
    controllerRef.current?.abort();
    try { await api("auth/logout", post({})); setMember(null); setProfile(null); setMessages([]); setError(""); }
    catch (failure) { report(failure); }
  }

  function choose(id: number) {
    if (busy || id === selected) return;
    setSelected(id); setProfile(null); setMessages([]); setMemories([]); setSchedules([]); setMonth(""); setError(""); setNotice("");
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || busy || !profile) return;
    setError(""); setNotice(""); setDraft(""); setBusy(true); setStatus("답변을 준비하고 있어요."); followRef.current = true;
    const replyIndex = messages.length + 1;
    setMessages((previous) => [...previous, { speaker: "fan", content: message, photo_url: null }, { speaker: "idol", content: "", photo_url: null }]);
    const controller = new AbortController(); controllerRef.current = controller;
    let reply = "", completed = false;
    try {
      const response = await fetch(`/api/idols/${selected}/messages/stream`, { ...post({ message }), signal: controller.signal });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new ApiError(response.status, body.detail || "대화를 시작하지 못했습니다.");
      }
      if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("응답 형식이 올바르지 않습니다.");
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const part = await reader.read();
        buffer += decoder.decode(part.value, { stream: !part.done });
        buffer = buffer.replace(/\r\n/g, "\n");
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const lines = block.split("\n"), name = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
          const raw = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
          if (!name || !raw) continue;
          const data = JSON.parse(raw);
          if (name === "status") setStatus(data.message);
          if (name === "token") {
            reply += data.text;
            setMessages((previous) => previous.map((item, index) => index === replyIndex ? { ...item, content: reply } : item));
          }
          if (name === "error") throw new Error(data.message || "답변을 완성하지 못했습니다.");
          if (name === "done") {
            completed = true;
            setMessages((previous) => previous.map((item, index) => index === replyIndex ? { ...item, photo_url: data.photo_url } : item));
          }
        }
        if (part.done) break;
      }
      if (!completed) throw new Error("연결이 끊겨 답변을 완성하지 못했습니다. 다시 시도해 주세요.");
      const memory = await api<{ memories: Memory[] }>(`idols/${selected}/memories`);
      setMemories(memory.memories);
    } catch (failure) {
      if (!controller.signal.aborted) {
        report(failure);
        setMessages((previous) => previous.map((item, index) => index === replyIndex ? { ...item, failed: true } : item));
        setDraft(message);
      }
    } finally { setBusy(false); setStatus(""); controllerRef.current = null; }
  }

  async function removeMemory(id: number) {
    setDeleting(id); setError("");
    try { await api(`idols/${selected}/memories/${id}`, { method: "DELETE" }); setMemories((previous) => previous.filter((item) => item.memory_id !== id)); setNotice("기억을 지웠습니다."); }
    catch (failure) { report(failure); }
    finally { setDeleting(null); }
  }

  async function filterSchedules(value: string) {
    setMonth(value); setError("");
    try { const data = await api<{ schedules: Schedule[] }>(`idols/${selected}/schedules${value ? `?month=${value}` : ""}`); setSchedules(data.schedules); }
    catch (failure) { report(failure); }
  }

  async function addSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setNotice(""); setScheduleBusy(true);
    const form = event.currentTarget, data = new FormData(form);
    try {
      await api("manager/schedules", post({ idol_number: selected, title: data.get("title"), kind: data.get("kind"), starts_at: data.get("starts_at") }));
      await filterSchedules(month); form.reset(); setNotice("새 일정을 등록했습니다.");
    } catch (failure) { report(failure); }
    finally { setScheduleBusy(false); }
  }

  const calendar = <><div className="section-heading"><div><p className="eyebrow">UPCOMING</p><h2>다가오는 일정</h2></div><label className="month-filter">월별 보기<input type="month" value={month} onChange={(event) => void filterSchedules(event.target.value)} /></label></div><div className="schedule-list">{schedules.length ? schedules.map((item) => <article className="schedule-card" key={item.schedule_number}><span className="tag">{item.kind}</span><h3>{item.title}</h3><p>{dateLabel(item.starts_at)}</p></article>) : <div className="empty-state">등록된 일정이 아직 없어요.</div>}</div></>;

  if (initializing) return <main className="loading-page"><span className="spinner" /><p>작업실 문을 열고 있어요.</p></main>;

  if (!member) return <main className="login-page"><section className="login-story"><Link className="brand" href="/">MIDNIGHT<span>STUDIO</span></Link><span className="orbit orbit-one" /><span className="orbit orbit-two" /><div className="story-copy"><p className="eyebrow">A QUIET MOMENT, JUST FOR YOU</p><h1>오늘의 끝에서,<br />너의 이야기를<br /><em>기다리고 있어.</em></h1><p>아이돌의 작업실에 남기는 작은 이야기.<br />우리의 대화와 기억이 쌓이는 곳.</p></div><span className="story-footer">VIRTUAL IDOL · PRIVATE CONVERSATIONS</span></section><section className="login-panel"><div className="login-box"><span className="small-star">✦</span><p className="eyebrow">WELCOME TO YOUR STUDIO</p><h2>{signup ? "처음 만나는 우리" : "아이돌의 작업실"}</h2><p className="muted">{signup ? "팬 계정을 만들고 이야기를 시작하세요." : "로그인하고 못다 한 이야기를 이어가세요."}</p><div className="auth-tabs"><button className={!signup ? "active" : ""} onClick={() => { setSignup(false); setError(""); }}>로그인</button><button className={signup ? "active" : ""} onClick={() => { setSignup(true); setError(""); }}>팬 가입</button></div>{error && <p className="alert error" role="alert">{error}</p>}<form onSubmit={authenticate} className="stack"><label>아이디<input name="username" autoComplete="username" required maxLength={50} /></label>{signup && <label>닉네임<input name="nickname" autoComplete="nickname" required maxLength={50} /></label>}<label>비밀번호<input name="password" type="password" autoComplete={signup ? "new-password" : "current-password"} required maxLength={128} /></label><button className="primary" disabled={authBusy}>{authBusy ? "잠시만 기다려 주세요…" : signup ? "가입하고 시작하기" : "작업실 들어가기 →"}</button></form><p className="login-note">팬과 매니저 모두 같은 로그인 화면을 사용합니다.</p></div></section></main>;

  return <div className="studio-shell"><aside className="sidebar"><Link href="/" className="brand">MIDNIGHT<span>STUDIO</span></Link><p className="sidebar-caption">나만의 작은 작업실</p><div className="sidebar-label">YOUR ARTISTS <span>{idols.length.toString().padStart(2, "0")}</span></div><nav className="artist-list" aria-label="아이돌 선택">{idols.map((idol) => <button className={`artist ${selected === idol.idol_number ? "selected" : ""}`} key={idol.idol_number} disabled={busy} onClick={() => choose(idol.idol_number)}><img src={media(idol.image_url)} alt="" /><span>{idol.name}<small>{selected === idol.idol_number ? "지금 이야기하는 중" : "작업실 방문하기"}</small></span>{selected === idol.idol_number && <i />}</button>)}</nav><div className="sidebar-bottom"><div className="member"><span>{member.nickname.slice(0, 1)}</span><div><strong>{member.nickname}</strong><small>{member.role === "manager" ? "매니저" : "팬 멤버"}</small></div></div>{member.role === "manager" && <Link className="manager-link" href={managerMode ? "/" : "/manager"}>{managerMode ? "← 팬 작업실" : "일정 관리 ↗"}</Link>}<button className="text-button" onClick={() => void logout()}>로그아웃</button></div></aside><main className="workspace"><header className="topbar"><div><span className="online-dot" />{managerMode ? "MANAGER DESK" : "YOUR PRIVATE STUDIO"}</div><span className="topbar-note">서두르지 않아도 괜찮아.</span></header>{error && <div className="alert error global-alert" role="alert">{error}<button aria-label="오류 안내 닫기" onClick={() => setError("")}>×</button></div>}{notice && <div className="alert success global-alert" role="status">{notice}</div>}{profile ? <><section className="profile-header"><img className="profile-photo" src={media(profile.image_url)} alt={`${profile.name} 프로필`} /><div className="profile-copy"><p className="eyebrow">THE ARTIST&apos;S ROOM · {String(profile.idol_number).padStart(2, "0")}</p><h1>{profile.name}<span>{profile.age}</span></h1><p>{profile.personality}</p><div className="profile-tags"><span>{profile.speaking_style}</span>{profile.likes.map((like) => <span key={like}>♥ {like}</span>)}</div></div><div className="profile-note"><span>✦</span><p>{profile.world}</p><small>{profile.look}</small></div></section>{managerMode ? member.role === "manager" ? <section className="manager-layout"><div className="panel"><p className="eyebrow">SCHEDULE MANAGEMENT</p><h2>새 일정 등록</h2><p className="muted">{profile.name}의 다음 만남을 준비해 주세요.</p><form className="stack" onSubmit={addSchedule}><label>일정 이름<input name="title" required maxLength={100} /></label><label>일정 종류<select name="kind"><option>라이브 방송</option><option>팬미팅</option><option>신곡 공개</option></select></label><label>한국 날짜와 시각<input name="starts_at" type="datetime-local" required /></label><button className="primary" disabled={scheduleBusy}>{scheduleBusy ? "등록 중…" : "일정 등록"}</button></form></div><div className="panel">{calendar}</div></section> : <section className="panel"><h2>매니저 전용 공간입니다.</h2><Link href="/">팬 작업실로 돌아가기 →</Link></section> : <section className="conversation-panel"><nav className="content-tabs" aria-label="작업실 메뉴"><button className={tab === "chat" ? "active" : ""} onClick={() => setTab("chat")}>대화 <span>CHAT</span></button><button className={tab === "schedule" ? "active" : ""} onClick={() => setTab("schedule")}>일정 <span>SCHEDULE</span></button><button className={tab === "memory" ? "active" : ""} onClick={() => setTab("memory")}>기억 <span>MEMORY</span></button></nav>{tab === "chat" ? <><div className="chat-list" ref={listRef} onScroll={() => { const list = listRef.current; if (list) followRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 100; }} aria-label="대화 기록">{!messages.length && <div className="chat-welcome"><span>✦</span><h2>여기서는, 네 이야기를 해.</h2><p>{profile.name}에게 인사를 건네 보세요.<br />지난 대화는 이 공간에 차곡차곡 남아요.</p><div className="suggestions">{["안녕", "다음 라이브 언제야?", "사인해줘"].map((text) => <button key={text} onClick={() => setDraft(text)}>{text} ↗</button>)}</div></div>}{messages.map((item, index) => <article key={index} className={`message ${item.speaker} ${item.failed ? "failed" : ""}`}>{item.speaker === "idol" && <img className="message-avatar" src={media(profile.image_url)} alt="" />}<div className="message-column"><small>{item.speaker === "fan" ? member.nickname : profile.name}</small><div className="bubble">{item.content || (busy && index === messages.length - 1 ? <span className="typing">•••</span> : "답변이 완료되지 않았습니다.")}{item.photo_url && <a href={media(item.photo_url)} target="_blank" rel="noreferrer"><img className="received-image" src={media(item.photo_url)} alt={`${profile.name}에게 받은 이미지`} /></a>}</div>{item.failed && <span className="incomplete">완성되지 않은 답변 · 입력창에서 다시 보낼 수 있어요.</span>}{item.created_at && <time>{dateLabel(item.created_at)}</time>}</div></article>)}</div>{busy && <div className="stream-status" role="status"><span className="spinner" />{status}</div>}<form className="composer" onSubmit={send}><textarea aria-label="보낼 메시지" placeholder={`${profile.name}에게 하고 싶은 이야기…`} value={draft} disabled={busy} rows={1} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} /><button className="send-button" type="submit" disabled={busy || !draft.trim()} aria-label="메시지 보내기">↑</button></form><p className="composer-note">Enter로 보내기 · Shift + Enter로 줄바꿈 <span>사진 요청은 하루 세 장, 사인은 횟수 제한 없이</span></p></> : tab === "schedule" ? <div className="tab-body">{calendar}</div> : <div className="tab-body"><div className="section-heading"><div><p className="eyebrow">LITTLE THINGS ABOUT YOU</p><h2>{profile.name}의 기억 속 이야기</h2></div><span className="count">{memories.length}</span></div><p className="muted">이 기억은 나와 {profile.name}의 대화에만 사용됩니다.</p><div className="memory-list">{memories.length ? memories.map((item) => <article className="memory-card" key={item.memory_id}><span>✦</span><div><p>{item.content}</p><small>{dateLabel(item.created_at)}</small></div><button className="text-button" disabled={deleting !== null} onClick={() => void removeMemory(item.memory_id)}>{deleting === item.memory_id ? "지우는 중" : "지우기"}</button></article>) : <div className="empty-state">아직 남겨 둔 기억이 없어요.<br />대화를 나누며 조금씩 알아 갈게요.</div>}</div></div>}</section>}</> : <section className="loading-page"><span className="spinner" /><p>작업실을 준비하고 있어요.</p></section>}<footer className="site-footer">MIDNIGHT STUDIO <span>작은 이야기가 오래 남는 곳.</span></footer></main></div>;
}
