// MindVault sync: Google sign-in + Firestore. Built into sync.js with esbuild (see README).
import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, connectAuthEmulator, signInWithCredential } from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  collection, doc, setDoc, getDoc, onSnapshot, waitForPendingWrites
} from 'firebase/firestore';

const clean = (o) => JSON.parse(JSON.stringify(o));

window.MVSync = {
  start(config, on) {
    const app = initializeApp(config);
    const auth = getAuth(app);
    const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
    if (MV_TEST) {
      connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      connectFirestoreEmulator(db, '127.0.0.1', 8080);
    }
    let user = null;
    let stops = [];
    const at = (...path) => doc(db, 'users', user.uid, ...path);
    const fail = (e) => on.error(e);
    let sending = 0;
    const send = (ref, data) => {
      sending += 1; on.status('sending');
      // With no internet this waits in the device's own queue and goes out later by itself.
      return setDoc(ref, clean(data), { merge: true }).catch(fail).finally(() => { sending -= 1; if (!sending) on.status('synced'); });
    };

    onAuthStateChanged(auth, (u) => {
      stops.forEach((s) => s()); stops = [];
      user = u;
      on.user(u ? { email: u.email, uid: u.uid } : null);
      if (!u) return;
      const opts = { includeMetadataChanges: true };
      stops.push(onSnapshot(collection(db, 'users', u.uid, 'topics'), opts, (snap) => {
        // On a new device, wait for the server's answer before sending anything.
        const ready = !snap.metadata.fromCache || snap.size > 0;
        on.topics(snap.docs.map((d) => d.data()), ready);
        if (!sending) on.status(snap.metadata.fromCache ? (navigator.onLine ? 'connecting' : 'offline') : 'synced');
      }, fail));
      stops.push(onSnapshot(at('meta', 'categories'), (d) => on.categories(d.exists() ? d.data() : null, !d.metadata.fromCache), fail));
    });

    return {
      signIn: () => signInWithPopup(auth, new GoogleAuthProvider()),
      ...(MV_TEST ? { signInForTest: (email) => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true }))) } : {}),
      signOut: () => signOut(auth),
      sendTopic: (id, patch) => user && send(at('topics', id), patch),
      sendCategories: (c) => user && send(at('meta', 'categories'), c),
      sendOriginal: (id, text) => user && send(at('originals', id), { text }),
      getOriginal: async (id) => { if (!user) return null; const d = await getDoc(at('originals', id)); return d.exists() ? d.data().text : null; },
      flush: () => waitForPendingWrites(db)
    };
  }
};
