import { json, currentUser } from "../lib/shared.mjs";
import { listRequests, activeAgentDirectory } from "../lib/requests.mjs";
import { listAgreements } from "../lib/agreement.mjs";
import { getRoster } from "../lib/texts.mjs";

// GET /api/agents -> who an agent can add as the secondary agent on a request: [{ email, name }], the current agents
// on the roster (activeAgentDirectory in requests.mjs), without the agent themselves. Names and emails only; POST /api/requests checks the pick against
// the same list. Loaded when the agent opens "Add a secondary agent" on the portal.
export default async (req) => {
  if (req.method !== "GET") return json(405, { error: "method_not_allowed" });
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  if (user.mustSign) return json(403, { error: "agreement_required" });
  const [all, agreements, roster] = await Promise.all([listRequests(), listAgreements().catch(() => []), getRoster().catch(() => ({ agents: [] }))]);
  return json(200, { agents: activeAgentDirectory(all, agreements, roster, user.email) });
};
export const config = { path: "/api/agents" };
