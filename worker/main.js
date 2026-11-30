// The starting point Cloudflare runs. It hands the shared page design (template/page.html) to the
// server, so every artist page is made from the same template the build script uses.
import worker from "./index.js";
import TEMPLATE from "../template/page.html";

const withTemplate = env => ({ ...env, PAGE_TEMPLATE: TEMPLATE });

export default {
  fetch: (request, env, ctx) => worker.fetch(request, withTemplate(env), ctx),
  scheduled: (event, env, ctx) => worker.scheduled(event, withTemplate(env), ctx),
};
