import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

export const maxDuration = 300;

const COOKIE = "idol_session";
type Context = { params: Promise<{ path: string[] }> };

function detail(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item?.msg === "string" ? item.msg : "입력값을 확인해 주세요.")).join(" ");
  }
  return "요청을 처리하지 못했습니다.";
}

async function proxy(request: NextRequest, context: Context) {
  const { path: segments } = await context.params;
  const path = segments.join("/");
  const method = request.method;
  const cookieStore = await cookies();
  if (method !== "GET") {
    const origin = request.headers.get("origin");
    // Next.js may normalize a local IP to localhost in nextUrl.
    const expectedOrigin = `${request.nextUrl.protocol}//${request.headers.get("host")}`;
    if (origin && origin !== expectedOrigin) {
      return NextResponse.json({ detail: "요청을 확인할 수 없습니다." }, { status: 403 });
    }
  }
  if (method === "POST" && path === "auth/logout") {
    cookieStore.delete(COOKIE);
    return NextResponse.json({ ok: true });
  }

  const publicAuth = method === "POST" && /^(auth\/login|auth\/signup)$/.test(path);
  const publicRead = method === "GET" && /^(idols|idols\/[1-9]\d*(?:\/schedules)?)$/.test(path);
  const privateRead = method === "GET" && /^(members\/me|idols\/[1-9]\d*\/(messages|memories))$/.test(path);
  const chat = method === "POST" && /^idols\/[1-9]\d*\/messages(?:\/stream)?$/.test(path);
  const removeMemory = method === "DELETE" && /^idols\/[1-9]\d*\/memories\/[1-9]\d*$/.test(path);
  const manager = method === "POST" && path === "manager/schedules";
  const media = method === "GET" && /^media\/(profiles|photos)\/[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(path);
  if (!(publicAuth || publicRead || privateRead || chat || removeMemory || manager || media)) {
    return NextResponse.json({ detail: "페이지를 찾을 수 없습니다." }, { status: 404 });
  }
  const token = cookieStore.get(COOKIE)?.value;
  if ((privateRead || chat || removeMemory || manager) && !token) {
    return NextResponse.json({ detail: "다시 로그인해 주세요." }, { status: 401 });
  }
  const base = process.env.API_URL;
  const serviceKey = process.env.SERVICE_API_KEY;
  if (!base || !serviceKey) {
    return NextResponse.json({ detail: "서비스 연결 설정을 준비하지 못했습니다. 관리자에게 알려 주세요." }, { status: 503 });
  }
  const upstreamPath = media ? path.slice("media/".length) : path;
  const url = new URL(`${base.replace(/\/$/, "")}/${upstreamPath}`);
  if (request.nextUrl.searchParams.has("month")) {
    url.searchParams.set("month", request.nextUrl.searchParams.get("month")!);
  }
  const headers: Record<string, string> = { "X-API-Key": serviceKey };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (method === "POST") headers["Content-Type"] = "application/json";
  if (chat && path.endsWith("/stream")) headers.Accept = "text/event-stream";

  try {
    const response = await fetch(url, {
      method,
      headers,
      body: method === "POST" ? await request.text() : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(240000)]),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const message = detail(body.detail);
      if (response.status === 401 && message.includes("서비스 API 키")) {
        return NextResponse.json({ detail: "서비스 연결 설정에 문제가 있습니다. 관리자에게 알려 주세요." }, { status: 502 });
      }
      if (response.status === 401 && !publicAuth) cookieStore.delete(COOKIE);
      return NextResponse.json(
        { detail: response.status >= 500 ? "챗봇 서버가 응답을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요." : message },
        { status: response.status },
      );
    }
    if (path === "auth/login") {
      const body = await response.json();
      if (typeof body.access_token !== "string") throw new Error("Invalid login response");
      cookieStore.set(COOKIE, body.access_token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 3600,
      });
      return NextResponse.json({ ok: true });
    }
    if (response.status === 204) return new NextResponse(null, { status: 204 });
    if (media) {
      return new NextResponse(response.body, {
        headers: { "Content-Type": response.headers.get("content-type") || "image/png", "Cache-Control": "private, max-age=300" },
      });
    }
    if (response.headers.get("content-type")?.includes("text/event-stream")) {
      return new NextResponse(response.body, {
        headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
      });
    }
    return NextResponse.json(await response.json(), { status: response.status });
  } catch {
    return NextResponse.json({ detail: "챗봇 서버에 연결할 수 없거나 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요." }, { status: 502 });
  }
}

export const GET = proxy;
export const POST = proxy;
export const DELETE = proxy;
