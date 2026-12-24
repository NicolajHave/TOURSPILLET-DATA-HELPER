// api/ingest.ts — Vercel Function: modtager aftenens data (holdet-priser,
// PCS-etaperesultat, PCS-ryttertyper), validerer dem med de samme regler som
// `npm run validate`, gemmer dem som ét commit i GitHub-repoet og svarer med en
// kvittering. Al logik ligger i src/ingest/ (handler.ts er HTTP-delen).
//
// Miljøvariabler (Vercel → Settings → Environment Variables):
//   TOURSPILLET_SECRET  delt kode (står i bogmærkerne; aldrig i repoet)
//   GITHUB_TOKEN        fine-grained token: Contents read/write på dette repo
//   GITHUB_REPO         valgfri, "ejer/repo" (ellers Vercels VERCEL_GIT_REPO_OWNER/SLUG)
//   GITHUB_BRANCH       valgfri, standard "main"
import { handleIngest } from '../src/ingest/handler.js';

export default {
  fetch(request: Request): Promise<Response> {
    return handleIngest(request, { env: process.env });
  },
};
