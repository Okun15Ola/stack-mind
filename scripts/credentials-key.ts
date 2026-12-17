// Prints a new master key for stored merchant keys (src/lib/credentials.ts).
//
//   npm run credentials-key
//
// Put the printed value in Vercel (stack-mind, Production) and in your
// .env.local as the master-key variable named in .env.example, yourself.
// Never paste it into a chat. Changing it later makes every stored key
// unreadable until each is stored again with npm run store-key.

import { newMasterKey } from "@/lib/credentials";

console.log(newMasterKey());
