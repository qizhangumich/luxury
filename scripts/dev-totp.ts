/** Prints current TOTP codes for the LOCAL test staff in .data/dev-credentials.json. */
import { readFileSync } from 'node:fs';
import { totp } from '../lib/server/crypto';

const { users } = JSON.parse(readFileSync('.data/dev-credentials.json', 'utf8'));
for (const [email, u] of Object.entries(users as Record<string, { totp_secret: string }>)) {
  console.log(`${email}  ${totp(u.totp_secret)}`);
}
