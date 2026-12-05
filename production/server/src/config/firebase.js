import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { getDatabase } from "firebase/database";
import dotenv from "dotenv";

dotenv.config();

const firebaseConfig = {
  apiKey: "AIzaSyARbSVZBpC4pb9odExegsdRVsUG9bE0jYo",
  authDomain: "tesla-charge-4a6e7.firebaseapp.com",
  projectId: "tesla-charge-4a6e7",
  storageBucket: "tesla-charge-4a6e7.firebasestorage.app",
  messagingSenderId: "797990386202",
  appId: "1:797990386202:web:40e25a1ffe8145a5d6afa3",
  databaseURL: "https://tesla-charge-4a6e7-default-rtdb.firebaseio.com",
};

export const app = initializeApp(firebaseConfig);

// Firestore: permanent data (charger setup, transactions history, billing)
export const db = getFirestore(app);

// Realtime Database: high-frequency live data (heartbeat, connector status, meter telemetry)
export const rtdb = getDatabase(app);

console.log(
  `[Firebase] Initialized Firestore + Realtime Database for project: ${firebaseConfig.projectId}`
);
