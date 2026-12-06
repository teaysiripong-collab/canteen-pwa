import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { getSupabaseConfig } from "@/lib/supabase/config";
import { RateLimiter, clientIp } from "@/lib/rate-limit";

// API routes (Excel and report downloads, health): 120 requests a minute per address. Without a
// proxy header there is no trustworthy address, so nothing is limited (local development).
const apiRequests = new RateLimiter({ limit: 120, windowMs: 60_000 });

/**
 * Keeps the Supabase session cookie fresh on every navigation. Authorization itself
 * happens on the server in each page and service call, never here.
 */
export async function middleware(request: NextRequest) {
  const ip = request.nextUrl.pathname.startsWith("/api/") ? clientIp(request.headers) : null;
  if (ip) {
    const check = apiRequests.hit(ip);
    if (!check.ok) {
      return NextResponse.json(
        { error: "ทำรายการบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่" },
        { status: 429, headers: { "Retry-After": String(check.retryAfterSeconds) } },
      );
    }
  }

  const config = getSupabaseConfig();
  if (!config) return NextResponse.next();

  let response = NextResponse.next({ request });

  const supabase = createServerClient(config.url, config.anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options?: object }>) {
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  await supabase.auth.getUser();
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
