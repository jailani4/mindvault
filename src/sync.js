// MindVault sync: Google sign-in + Firestore. Built into sync.js with esbuild (see README).
import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, connectAuthEmulator, signInWithCredential } from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  collection, doc, setDoc, getDoc, deleteDoc, onSnapshot, waitForPendingWrites, Bytes
} from 'firebase/firestore';

const clean = (o) => JSON.parse(JSON.stringify(o));
const TEXT_PART = 250000;
const PART = 900 * 1024; // one Firestore document holds at most 1 MiB, so files are kept in parts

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
      on.user(u ? { email: u.email, uid: u.uid, name: u.displayName || '' } : null);
      if (!u) return;
      const opts = { includeMetadataChanges: true };
      stops.push(onSnapshot(collection(db, 'users', u.uid, 'topics'), opts, (snap) => {
        // On a new device, wait for the server's answer before sending anything.
        const ready = !snap.metadata.fromCache || snap.size > 0;
        on.topics(snap.docs.map((d) => d.data()), ready);
        if (!sending) on.status(snap.metadata.fromCache ? (navigator.onLine ? 'connecting' : 'offline') : 'synced');
      }, fail));
      stops.push(onSnapshot(at('meta', 'reset'), opts, (d) => on.reset(d.exists() ? d.data().at || 0 : 0, d.exists() || !d.metadata.fromCache), fail));
      stops.push(onSnapshot(collection(db, 'users', u.uid, 'fileinfo'), opts, (snap) => on.files(snap.docs.map((d) => d.data()), !snap.metadata.fromCache), fail));
      stops.push(onSnapshot(at('meta', 'prefs'), opts, (d) => on.prefs(d.exists() ? d.data() : null, !d.metadata.fromCache), fail));
      stops.push(onSnapshot(at('meta', 'categories'), opts, (d) => on.categories(d.exists() ? d.data() : null, !d.metadata.fromCache), fail));
    });

    return {
      signIn: () => signInWithPopup(auth, new GoogleAuthProvider()),
      ...(MV_TEST ? { signInForTest: (email) => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true }))) } : {}),
      signOut: () => signOut(auth),
      sendTopic: (id, patch) => user && send(at('topics', id), patch),
      sendCategories: (c) => user && send(at('meta', 'categories'), c),
      // Long texts are kept in parts too. The first part is written last, so a half-sent text is never taken as complete.
      sendOriginal: (id, text) => {
        if (!user) return;
        const cuts = [0];
        while (text.length - cuts[cuts.length - 1] > TEXT_PART) { let end = cuts[cuts.length - 1] + TEXT_PART; if (/[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1; cuts.push(end); }
        for (let n = 1; n < cuts.length; n++) send(at('originals', `${id}__${n}`), { text: text.slice(cuts[n], cuts[n + 1]) });
        send(at('originals', id), { text: text.slice(0, cuts[1]), parts: cuts.length });
      },
      getOriginal: async (id) => {
        if (!user) return null;
        const d = await getDoc(at('originals', id));
        if (!d.exists()) return null;
        const more = await Promise.all(Array.from({ length: (d.data().parts || 1) - 1 }, (_, n) => getDoc(at('originals', `${id}__${n + 1}`))));
        return more.every((x) => x.exists()) ? d.data().text + more.map((x) => x.data().text).join('') : null;
      },
      // Recordings and pictures: all parts first, then the card that says the file is complete.
      sendFile: async (id, blob, type) => {
        const buf = new Uint8Array(await blob.arrayBuffer());
        const parts = Math.max(1, Math.ceil(buf.length / PART));
        for (let n = 0; n < parts; n++) await setDoc(at('files', `${id}_${n}`), { file: id, n, data: Bytes.fromUint8Array(buf.slice(n * PART, (n + 1) * PART)) });
        await setDoc(at('fileinfo', id), { id, type: type || '', size: buf.length, parts, at: Date.now() });
      },
      getFile: async (id) => {
        if (!user) return null;
        const info = await getDoc(at('fileinfo', id));
        if (!info.exists() || info.data().removed) return null;
        const { parts, type, size } = info.data();
        const docs = await Promise.all(Array.from({ length: parts }, (_, n) => getDoc(at('files', `${id}_${n}`))));
        if (docs.some((d) => !d.exists())) return null;
        const blob = new Blob(docs.map((d) => d.data().data.toUint8Array()), { type });
        return blob.size === size ? blob : null;
      },
      // Space guard: take the cloud copy away, but leave a small card so no device sends the file again.
      // "clearing" stays until every part is gone, so an interrupted removal is finished the next time.
      removeCopy: async (info) => {
        const card = { id: info.id, type: info.type || '', at: info.at || 0, removed: true };
        await setDoc(at('fileinfo', info.id), { ...card, size: info.size, parts: info.parts, clearing: true });
        for (let n = 0; n < info.parts; n++) await deleteDoc(at('files', `${info.id}_${n}`));
        await setDoc(at('fileinfo', info.id), { ...card, size: 0, parts: 0, clearing: false });
      },
      sendPrefs: (p) => user && send(at('meta', 'prefs'), p),
      deleteFile: async (info) => {
        await deleteDoc(at('fileinfo', info.id));
        for (let n = 0; n < info.parts; n++) await deleteDoc(at('files', `${info.id}_${n}`));
      },
      deleteOriginal: async (id) => {
        const d = await getDoc(at('originals', id));
        for (let n = 1; n < ((d.exists() && d.data().parts) || 1); n++) await deleteDoc(at('originals', `${id}__${n}`));
        await deleteDoc(at('originals', id));
      },
      deleteTopic: (id) => deleteDoc(at('topics', id)),
      sendReset: (time) => setDoc(at('meta', 'reset'), { at: time }),
      flush: () => waitForPendingWrites(db)
    };
  }
};
