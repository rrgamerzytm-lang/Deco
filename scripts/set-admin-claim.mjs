/**
 * Trusted server-side script to assign Firebase Admin custom claims (`admin: true`)
 * and create the corresponding `/admins/{uid}` Firestore marker document.
 *
 * Usage (requires a user-owned Firebase project & Application Default Credentials with
 * roles/firebaseauth.admin and roles/datastore.user):
 *   node scripts/set-admin-claim.mjs <user-email>
 */

import fs from 'node:fs';
import path from 'node:path';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const email = process.argv[2]?.trim();
if (!email) {
  console.error('Usage: node scripts/set-admin-claim.mjs <user-email>');
  process.exit(1);
}

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const app = getApps().length
  ? getApp()
  : initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || config.projectId });

const auth = getAuth(app);
const db =
  config.firestoreDatabaseId && config.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, config.firestoreDatabaseId)
    : getFirestore(app);

const user = await auth.getUserByEmail(email);
await auth.setCustomUserClaims(user.uid, { ...(user.customClaims ?? {}), admin: true });
await db.collection('admins').doc(user.uid).set({
  uid: user.uid,
  email: user.email ?? email,
  createdAt: FieldValue.serverTimestamp(),
});

console.log(`Assigned admin custom claim and /admins/${user.uid} marker to ${user.email} (${user.uid}).`);
