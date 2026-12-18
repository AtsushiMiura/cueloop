import { json } from '../db/index.ts';
export async function advertiseEvents(r: Response) {
  const raw = await r.text();
  const attach = (v: string) => {
    const data = JSON.parse(v);
    if (data.result?.capabilities) data.result.capabilities.events = {};
    return json(data);
  };
  const headers = new Headers(r.headers);
  headers.delete('content-length');
  return new Response(
    r.headers.get('content-type')?.includes('text/event-stream')
      ? raw.replace(/^data: *(.+)$/m, (_, body) => 'data: ' + attach(body))
      : attach(raw),
    { headers },
  );
}
