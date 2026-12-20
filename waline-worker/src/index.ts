import { createWalineWorker } from "@waline/worker";
import type { D1Database } from "@waline/worker";

interface Env {
  DB: D1Database;
  JWT_TOKEN: string;
  SITE_NAME: string;
  SITE_URL: string;
}

export default createWalineWorker<Env>();
