import { createInvite, openDb } from "../server/db";

const name = process.argv[2]?.toLowerCase();
if (name !== "mama" && name !== "deniz") {
  console.error("Verwendung: npm run invite -- mama|deniz");
  process.exit(1);
}

const db = openDb();
const person = db
  .prepare("SELECT * FROM people WHERE lower(name) = ?")
  .get(name) as { id: string; name: string } | undefined;
if (!person) {
  console.error(`Keine Person namens „${name}“ gefunden.`);
  process.exit(1);
}

const invite = createInvite(db, person.id);
const base = (process.env.PUBLIC_URL ?? "http://localhost:4310").replace(/\/$/, "");
const codePretty = invite.code.match(/../g)!.join(" ");

console.log(`\nEinladung für ${person.name} (gültig 24 Stunden):\n`);
console.log(`  Link: ${base}/join/${invite.token}`);
console.log(`  Code: ${codePretty}\n`);
