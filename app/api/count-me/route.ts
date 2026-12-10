import type { NextRequest } from "next/server";
import { COUNT_ME_PATH, NO_TRACK, NO_TRACK_MAX_AGE, hasNoTrackCookie } from "@/lib/no-track";

// The owner's switch for keeping a browser out of the visit counts (see
// lib/no-track.ts). ?set=off stops counting it, ?set=on starts again, and
// without either the page only says which it is. No sign-in: it changes
// nothing but the caller's own cookie, and the admin's session isn't
// available on the shop's domain.

const page = (off: boolean, change: boolean) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Visit counting | Curiouser Records</title>
<style>
  body { margin: 0; background: #f6efdf; color: #2b2118; font: 18px/1.55 Georgia, serif; }
  main { max-width: 32rem; margin: 0 auto; padding: 4rem 1.5rem; }
  h1 { font-size: 1.75rem; line-height: 1.2; font-weight: 400; }
  a { color: inherit; }
  li { margin: .5rem 0; }
</style>
</head>
<body>
<main>
<h1>${off ? "This browser isn’t counted" : "This browser is counted"}</h1>
<p>${
  off
    ? "Your visits from this browser stay out of the shop’s numbers for about a year. Open this page again in every other browser you use, on your phone too. Private windows are always counted."
    : "Visits from this browser show up in the shop’s numbers like anyone else’s."
}</p>
<ul>
<li><a href="${COUNT_ME_PATH}?set=${off ? "on" : "off"}">${off ? "Count this browser again" : "Don’t count this browser"}</a></li>
<li><a href="/">Go to the shop</a></li>
</ul>
</main>
${
  // The older flag, kept in localStorage, also stops the counting: turning
  // it back on clears the flag, and a browser that only has the flag gets
  // the cookie.
  off
    ? ""
    : `<script>try{${
        change
          ? `localStorage.removeItem("${NO_TRACK}")`
          : `if(localStorage.getItem("${NO_TRACK}"))location.replace("${COUNT_ME_PATH}?set=off")`
      }}catch{}</script>`
}
</body>
</html>`;

export function GET(req: NextRequest) {
  const set = req.nextUrl.searchParams.get("set");
  const change = set === "off" || set === "on";
  const off = change ? set === "off" : hasNoTrackCookie(req.headers.get("cookie"));
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (change) {
    // Readable by scripts on purpose: the tracker and Vercel Analytics
    // check it in the browser.
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    headers.set(
      "Set-Cookie",
      `${NO_TRACK}=${off ? "1" : ""}; Path=/; Max-Age=${off ? NO_TRACK_MAX_AGE : 0}; SameSite=Lax${secure}`
    );
  }
  return new Response(page(off, change), { headers });
}
