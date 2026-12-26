// PROTOTYPE, throwaway: the three phone layouts side by side in phone-sized frames.
import { useRef, useState } from "react";
import { Form, useLoaderData } from "react-router";
import type { Route } from "./+types/prototype.phone";
import { getCurrentUserId } from "~/lib/session";
import { people, variants, type PushState, type VariantKey, type Volume } from "~/components/prototype-notification-feed";
import { cn } from "~/lib/utils";

export async function loader({ request }: Route.LoaderArgs) {
  return { userId: await getCurrentUserId(request) };
}

const pages = {
  Courses: "/courses",
  Lesson: "/courses/introduction-to-typescript/lessons/1",
  Notifications: "/notifications",
  Settings: "/settings",
};
const sizes = { "Small (360)": [360, 640], "Usual (390)": [390, 760] } as const;

export default function PhonePrototype() {
  const { userId } = useLoaderData<typeof loader>();
  const [page, setPage] = useState<keyof typeof pages>("Courses");
  const [volume, setVolume] = useState<Volume>("normal");
  const [push, setPush] = useState<PushState>("iphone");
  const [size, setSize] = useState<keyof typeof sizes>("Usual (390)");
  const [run, setRun] = useState(0);
  const frames = useRef<HTMLDivElement>(null);
  const [width, height] = sizes[size];
  const pill = (on: boolean) => cn("rounded-full px-2.5 py-1", on ? "bg-yellow-300 text-black" : "text-white/70 hover:text-white");
  const group = "flex items-center gap-1";

  return (
    <div className="min-h-screen bg-neutral-200 pb-10 dark:bg-neutral-800">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-6 gap-y-1 bg-black px-4 py-2 text-xs text-white">
        <Form method="post" action="/api/switch-user?redirectTo=/prototype/phone" reloadDocument className={group}>
          <span className="text-white/50">Person</span>
          {people.map((p) => <button key={p.id} name="userId" value={p.id} className={pill(p.id === userId)}>{p.label}</button>)}
        </Form>
        <div className={group}><span className="text-white/50">Page</span>
          {(Object.keys(pages) as (keyof typeof pages)[]).map((p) => <button key={p} onClick={() => { setPage(p); setRun(run + 1); }} className={pill(p === page)}>{p}</button>)}
        </div>
        <div className={group}><span className="text-white/50">Feed</span>
          {(["normal", "empty", "busy"] as const).map((v) => <button key={v} onClick={() => setVolume(v)} className={cn(pill(v === volume), "capitalize")}>{v}</button>)}
          <button onClick={() => frames.current?.querySelectorAll("iframe").forEach((f) => f.contentWindow?.postMessage("prototype-arrive", window.location.origin))} className="rounded-full border border-white/40 px-2.5 py-1">+ one arrives</button>
        </div>
        <div className={group}><span className="text-white/50">Push (Settings)</span>
          {(["iphone", "off", "on", "blocked"] as const).map((v) => <button key={v} onClick={() => setPush(v)} className={cn(pill(v === push), "capitalize")}>{v}</button>)}
        </div>
        <div className={group}><span className="text-white/50">Screen</span>
          {(Object.keys(sizes) as (keyof typeof sizes)[]).map((v) => <button key={v} onClick={() => setSize(v)} className={pill(v === size)}>{v}</button>)}
        </div>
      </div>
      <div ref={frames} className="flex justify-center gap-6 overflow-x-auto p-6 max-[1260px]:justify-start">
        {(Object.keys(variants) as VariantKey[]).map((v) => {
          const name = `${v}|${volume}|${push}`;
          return (
            <figure key={v} className="shrink-0">
              <figcaption className="mb-2 text-center text-sm font-semibold">{v}: {variants[v]}</figcaption>
              <iframe key={`${name}|${page}|${run}`} name={name} title={`Layout ${v}`} src={pages[page]} width={width} height={height}
                className="rounded-3xl border-8 border-black bg-background" />
            </figure>
          );
        })}
      </div>
    </div>
  );
}
