import { generateVAPIDKeys } from "web-push";

// Makes a pair of keys for push and prints them, ready for .env. Nothing is
// saved. See "Push" in README.md.

const { publicKey, privateKey } = generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
