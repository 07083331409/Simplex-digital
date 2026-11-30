
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";
import {
  deleteDoc,
  doc,
  getFirestore
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";
import {
  deleteToken,
  getMessaging,
  getToken,
  isSupported
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-messaging.js";
import {
  getId,
  getInstallations
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-installations.js";

const firebaseConfig = {
  apiKey: "AIzaSyBqbUqlgPpDK3rcGp9ON1uArN_PYUre1rY",
  authDomain: "simplexping.firebaseapp.com",
  projectId: "simplexping",
  storageBucket: "simplexping.firebasestorage.app",
  messagingSenderId: "1041240168478",
  appId: "1:1041240168478:web:3501f8a1fc1b093ae9760f",
  measurementId: "G-3S3M0DDDDR"
};

// Initialize Firebase
export const app = initializeApp(firebaseConfig);

// Initialize Authentication
export const auth = getAuth(app);

// Initialize Firestore Database
export const db = getFirestore(app);

export async function removeCurrentDevicePushRegistration(user) {
  if (!user?.uid || auth.currentUser?.uid !== user.uid) {
    throw new Error("The authenticated user changed before device cleanup.");
  }

  const installationId = await getId(getInstallations(app));

  if (auth.currentUser?.uid !== user.uid) {
    throw new Error("The authenticated user changed before device cleanup.");
  }

  await deleteDoc(doc(db, "users", user.uid, "pushDevices", installationId));
}

export {
  deleteToken,
  getId,
  getInstallations,
  getMessaging,
  getToken,
  isSupported
};

console.log("SIMPLEXPING Firebase connected successfully!");
