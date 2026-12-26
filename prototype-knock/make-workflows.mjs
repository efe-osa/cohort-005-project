// PROTOTYPE, throwaway: writes one Knock workflow per Notification type.
import { mkdirSync, writeFileSync } from "node:fs";
const w = {
  reply: ["Learning", "**{{data.who}}** replied to your discussion on **{{data.lesson}}**"],
  discussion: ["Teaching", "**{{data.who}}** started a discussion on **{{data.lesson}}** in {{data.course}}"],
  "course-status": ["Teaching", "**{{data.course}}** was changed from {{data.from}} to {{data.status}} by a Platform Admin"],
  "refund-approved": ["Purchases", "Your refund request for **{{data.course}}** was approved. We're processing your refund of {{data.amount}}."],
  "refund-declined": ["Purchases", "Your refund request for **{{data.course}}** was declined. Reason: {{data.reason}}"],
  "seat-claimed": ["Team", "**{{data.who}}** claimed a seat in **{{data.course}}**. {{data.claimed}} of 10 claimed."],
  "refund-requested": ["Platform", "**{{data.who}}** asked for a refund of {{data.amount}} for **{{data.course}}**"],
  "role-changed": ["Account", "Your role is now **{{data.role}}**"],
};
for (const [kind, [, markdown]] of Object.entries(w)) {
  const dir = new URL(`./workflows/prototype-${kind}/`, import.meta.url);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL("workflow.json", dir), JSON.stringify({
    name: `Prototype: ${kind}`,
    steps: [{ ref: "feed", type: "channel", channel_key: "in-app", template: { markdown_body: markdown, action_url: "{{data.to}}" } }],
  }, null, 2) + "\n");
}
