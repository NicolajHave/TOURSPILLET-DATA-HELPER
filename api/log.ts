// Vercel Function: /api/log — beslutningsloggen uden for browseren.
//   GET  -> det gemte tilstandsdokument (kræver Authorization: Bearer <TOURSPILLET_SECRET>)
//           ?known=N  -> { unchanged: true } hvis intet er nyt siden version N
//           ?history=1 -> de seneste 50 gemte versioner
//   PUT  -> { baseVersion, changes }: serveren fletter enhedens ændringer ind og svarer med det nye dokument
//           { restoreVersion: N }: rul tilbage til version N (bliver en ny version; historikken bevares)
// Logikken ligger i src/logstore/handler.ts (testet). Her kobles kun miljø og Supabase på.
// Format: web-handler (`export default { fetch }`) som beskrevet i Vercels Functions-dokumentation.
import { createLogHandler } from '../src/logstore/handler.js';
import { createSupabaseStore } from '../src/logstore/supabase.js';
import type { LogStore } from '../src/logstore/types.js';

let store: LogStore | undefined;
const handle = createLogHandler({
  env: process.env,
  getStore: () => (store ??= createSupabaseStore(process.env.SUPABASE_URL as string, process.env.SUPABASE_SERVICE_ROLE_KEY as string)),
});

export default {
  fetch(request: Request): Promise<Response> {
    return handle(request);
  },
};
