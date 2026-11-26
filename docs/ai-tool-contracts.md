# AI Interaction Zone — tool contracts

Spec §4.4, §7. Implementation: `lib/server/ai/tools.ts` (dispatcher) → `supabase/migrations/0005_ai_gateway_messaging.sql` (`ai_gateway.*`).

**Invariants**

* The model never supplies identity. `customer_session` from the spec is the opaque conversation session created by the messaging gateway for a *verified* sender; the dispatcher injects its hash. Tool schemas contain no customer/phone/session fields (asserted in tests).
* All tools are `strict: true`; arguments are re-validated with zod (`.strict()` rejects extra keys). Invalid → denied + audited.
* Unknown tool names → denied + audited + `security_events(ai_tool_denied)`.
* Free text from the model (`summary`) is re-redacted before storage.
* Outputs: approved public fields or opaque ids/status codes. The `gw_ai` role cannot read anything else, so a dispatcher bug still cannot leak vault data.

| Tool (model-facing) | Spec function | DB function | Session | Returns |
|---|---|---|---|---|
| `list_public_watches(collection, material, movement, available_only)` | `list_public_watches(filters)` | `ai_gateway.list_public_watches(jsonb)` | no | ≤8 approved watches |
| `get_public_watch_details(public_watch_id)` | same | `ai_gateway.get_public_watch_details` | no | approved fields |
| `get_approved_offer(public_watch_id)` | same | `ai_gateway.get_approved_offer` | no | approved offer + drop state, or *no offer* note |
| `get_todays_drop()` | (read-only addition) | `api_public.today_drop()` | no | live/next drop |
| `join_daily_drop(drop_id)` | `join_daily_drop(customer_session, drop_id)` | `ai_gateway.join_daily_drop(bytea, uuid)` | **required** | `registered` / `registration_closed` / … |
| `get_my_reservation_status(reservation_id\|null)` | same | `ai_gateway.get_my_reservation_status` | **required** | own rows only; empty for others |
| `create_customer_inquiry(public_watch_id\|null, summary)` | same | `ai_gateway.create_customer_inquiry` | **required** | `recorded` (rate-limited 5/day) |
| `request_human_handoff(reason_code, summary, public_watch_id\|null)` | same | `ai_gateway.request_human_handoff` | **required** | creates CRM case with redacted summary |
| `send_customer_message(template_id)` | `send_customer_message(customer_id, approved_template_id)` | `ai_gateway.send_customer_message(bytea, text)` | **required** | `queued`/`denied`; only `ai_allowed` templates; marketing needs consent |

`reason_code` ∈ payment_or_closing, discount_request, authenticity_question, condition_question, complaint_or_return, privacy_request, unusual_shipping, possible_fraud, identity_unclear, verification_failed, customer_asked_for_human, permission_boundary (spec §7 escalation list).

**Model configuration** (`lib/server/ai/assistant.ts`): `claude-opus-5-5` (override `GWV_AI_MODEL`), effort `low` for chat latency, server-side refusal fallbacks enabled (`server-side-fallback-2026-07-01`, `fallbacks: "default"`), max 6 tool iterations, system prompt cached. On refusal or error the customer receives a neutral AI-disclosed handoff message. Conversation memory keeps only redacted text turns for 30 minutes in process memory.
