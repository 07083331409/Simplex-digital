import { auth, db } from "./firebase.js";
import {
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" }
];
const RING_TIMEOUT_MS = 45000;
const TERMINAL_STATES = new Set([
  "rejected",
  "cancelled",
  "ended",
  "missed"
]);

let currentUser = null;
let incomingCallsStop = null;
let activeCall = null;
let incomingCall = null;
let incomingCallLoadingId = null;
let incomingExpiryTimer = null;
let callActionInProgress = false;
let elements = null;

function createCallDialog() {
  if (elements) return elements;

  const overlay = document.createElement("section");
  overlay.className = "voice-call-overlay";
  overlay.id = "voiceCallOverlay";
  overlay.hidden = true;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "voiceCallTitle");

  const panel = document.createElement("div");
  panel.className = "voice-call-panel";

  const title = document.createElement("h2");
  title.id = "voiceCallTitle";
  title.textContent = "SIMPLEXPING voice call";

  const peerName = document.createElement("p");
  peerName.className = "voice-call-peer";

  const status = document.createElement("p");
  status.className = "voice-call-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const remoteAudio = document.createElement("audio");
  remoteAudio.autoplay = true;
  remoteAudio.playsInline = true;
  remoteAudio.setAttribute("aria-label", "Call audio");

  const actions = document.createElement("div");
  actions.className = "voice-call-actions";

  const accept = document.createElement("button");
  accept.type = "button";
  accept.textContent = "Accept";
  accept.hidden = true;
  accept.disabled = true;

  const reject = document.createElement("button");
  reject.type = "button";
  reject.textContent = "Reject";
  reject.hidden = true;
  reject.disabled = true;

  const end = document.createElement("button");
  end.type = "button";
  end.textContent = "End call";
  end.hidden = true;
  end.disabled = true;

  const mute = document.createElement("button");
  mute.type = "button";
  mute.textContent = "Mute microphone";
  mute.hidden = true;
  mute.disabled = true;

  actions.append(accept, reject, end, mute);
  panel.append(title, peerName, status, remoteAudio, actions);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  elements = { overlay, peerName, status, remoteAudio, accept, reject, end, mute };
  accept.addEventListener("click", () => {
    runCallAction(acceptIncomingCall);
  });
  reject.addEventListener("click", () => {
    runCallAction(rejectIncomingCall);
  });
  end.addEventListener("click", () => {
    runCallAction(endCurrentCall);
  });
  mute.addEventListener("click", toggleMute);

  return elements;
}

async function runCallAction(action) {
  if (callActionInProgress) return;

  if (
    (action === acceptIncomingCall || action === rejectIncomingCall) &&
    !isValidIncomingCall(incomingCall?.data, currentUser)
  ) {
    clearIncomingInvitation();
    if (!activeCall) hideCallDialog();
    return;
  }
  if ((action === endCurrentCall || action === toggleMute) && !activeCall) {
    hideCallDialog();
    return;
  }

  callActionInProgress = true;
  const ui = createCallDialog();
  [ui.accept, ui.reject, ui.end, ui.mute].forEach(button => {
    button.disabled = true;
  });
  try {
    await action();
  } catch (error) {
    showCallError(error);
  } finally {
    callActionInProgress = false;
    [ui.accept, ui.reject, ui.end, ui.mute].forEach(button => {
      button.disabled = button.hidden;
    });
  }
}

function showCallError(error) {
  console.error("Voice call error:", error);

  if (activeCall) {
    setActiveView(
      error instanceof Error ? error.message : "The call could not be completed."
    );
    return;
  }

  if (!isValidIncomingCall(incomingCall?.data, currentUser)) {
    clearIncomingInvitation();
    hideCallDialog();
    return;
  }

  const ui = createCallDialog();
  ui.overlay.hidden = false;
  ui.status.textContent =
    error instanceof Error ? error.message : "The call could not be completed.";
  ui.accept.hidden = false;
  ui.reject.hidden = false;
  ui.end.hidden = true;
  ui.mute.hidden = true;
  ui.accept.disabled = false;
  ui.reject.disabled = false;
}

function setIncomingView(callId, data, name) {
  if (!isValidIncomingCall(data, currentUser)) {
    clearIncomingInvitation();
    hideCallDialog();
    return;
  }

  const ui = createCallDialog();
  if (incomingExpiryTimer) window.clearInterval(incomingExpiryTimer);
  incomingCall = { callId, data, name };
  ui.overlay.hidden = false;
  ui.peerName.textContent = name;
  ui.status.textContent = "Incoming voice call";
  ui.accept.hidden = false;
  ui.reject.hidden = false;
  ui.end.hidden = true;
  ui.mute.hidden = true;
  ui.accept.disabled = false;
  ui.reject.disabled = false;
  ui.end.disabled = true;
  ui.mute.disabled = true;
  incomingExpiryTimer = window.setInterval(() => {
    if (incomingCall?.callId !== callId || activeCall) return;
    if (Date.now() < getTimestampMillis(data.expiresAt)) return;

    const userId = currentUser?.uid;
    clearIncomingInvitation();
    hideCallDialog();
    if (!userId) return;

    updateDoc(doc(db, "voiceCalls", callId), {
      status: "missed",
      missedBy: userId,
      missedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }).catch(error => {
      console.error("Could not mark the expired incoming call as missed:", error);
    });
  }, 1000);
}

function clearIncomingInvitation() {
  if (incomingExpiryTimer) window.clearInterval(incomingExpiryTimer);
  incomingExpiryTimer = null;
  incomingCall = null;
}

function setActiveView(message) {
  if (!activeCall) {
    hideCallDialog();
    return;
  }

  const ui = createCallDialog();
  ui.overlay.hidden = false;
  ui.peerName.textContent = activeCall?.peerName || "SIMPLEXPING member";
  ui.status.textContent = message;
  ui.accept.hidden = true;
  ui.reject.hidden = true;
  ui.end.hidden = false;
  ui.mute.hidden = false;
  ui.accept.disabled = true;
  ui.reject.disabled = true;
  ui.end.disabled = false;
  ui.mute.disabled = false;
}

function hideCallDialog() {
  const ui = createCallDialog();
  ui.overlay.hidden = true;
  [ui.accept, ui.reject, ui.end, ui.mute].forEach(button => {
    button.hidden = true;
    button.disabled = true;
  });
  ui.remoteAudio.srcObject = null;
}

function setTerminalView() {
  hideCallDialog();
}

async function getProfileName(uid) {
  const profile = await getDoc(doc(db, "users", uid));
  if (!profile.exists()) return "SIMPLEXPING member";

  const name = profile.data().fullName;
  return typeof name === "string" && name.trim()
    ? name.trim()
    : "SIMPLEXPING member";
}

function getTimestampMillis(value) {
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return 0;
}

function isValidIncomingCall(data, user) {
  return Boolean(
    user?.uid &&
    data?.calleeId === user.uid &&
    data.status === "ringing" &&
    getTimestampMillis(data.expiresAt) > Date.now()
  );
}

function serializeCandidate(candidate) {
  const result = {
    candidate: candidate.candidate,
    createdAt: serverTimestamp()
  };
  if (typeof candidate.sdpMid === "string") result.sdpMid = candidate.sdpMid;
  if (Number.isInteger(candidate.sdpMLineIndex)) {
    result.sdpMLineIndex = candidate.sdpMLineIndex;
  }
  if (typeof candidate.usernameFragment === "string") {
    result.usernameFragment = candidate.usernameFragment;
  }
  return result;
}

function candidateInit(data) {
  const result = { candidate: data.candidate };
  if (typeof data.sdpMid === "string") result.sdpMid = data.sdpMid;
  if (Number.isInteger(data.sdpMLineIndex)) {
    result.sdpMLineIndex = data.sdpMLineIndex;
  }
  if (typeof data.usernameFragment === "string") {
    result.usernameFragment = data.usernameFragment;
  }
  return result;
}

function addLocalTracks(peer, stream) {
  stream.getAudioTracks().forEach(track => peer.addTrack(track, stream));
}

function createPeer(stream, candidateWriter) {
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
    throw new Error("Voice calling is not supported by this browser.");
  }
  if (!window.isSecureContext) {
    throw new Error("Voice calling requires a secure HTTPS connection.");
  }

  const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  addLocalTracks(peer, stream);
  peer.ontrack = event => {
    const remoteStream = event.streams[0];
    if (!remoteStream) return;
    const audio = createCallDialog().remoteAudio;
    audio.srcObject = remoteStream;
    audio.play().catch(() => {
      createCallDialog().status.textContent =
        "Tap the page to allow call audio playback.";
    });
  };
  peer.onconnectionstatechange = () => {
    if (!activeCall || activeCall.peer !== peer) return;
    if (peer.connectionState === "connected") {
      setActiveView("Connected");
    } else if (peer.connectionState === "failed") {
      setActiveView("Connection failed. End the call and try again.");
    } else if (peer.connectionState === "disconnected") {
      setActiveView("Connection interrupted. Trying to reconnect…");
    }
  };
  peer.onicecandidate = event => {
    if (event.candidate?.candidate) candidateWriter(event.candidate);
  };
  return peer;
}

async function saveCandidate(callId, side, candidate) {
  await addDoc(
    collection(db, "voiceCalls", callId, side),
    serializeCandidate(candidate)
  );
}

function listenForRemoteCandidates(state) {
  const side = state.role === "caller"
    ? "calleeCandidates"
    : "callerCandidates";
  const candidateQuery = query(
    collection(db, "voiceCalls", state.callId, side)
  );

  state.stopCandidates = onSnapshot(candidateQuery, snapshot => {
    snapshot.docChanges().forEach(change => {
      if (change.type !== "added") return;
      try {
        const candidate = new RTCIceCandidate(candidateInit(change.doc.data()));
        if (state.peer.remoteDescription) {
          state.peer.addIceCandidate(candidate).catch(showCallError);
        } else {
          state.pendingRemoteCandidates.push(candidate);
        }
      } catch (error) {
        showCallError(error);
      }
    });
  }, showCallError);
}

async function flushRemoteCandidates(state) {
  const queued = state.pendingRemoteCandidates.splice(0);
  for (const candidate of queued) {
    await state.peer.addIceCandidate(candidate);
  }
}

function listenToCall(state) {
  state.stopCall = onSnapshot(state.ref, snapshot => {
    (async () => {
      if (!snapshot.exists()) {
        releaseCall();
        clearIncomingInvitation();
        setTerminalView();
        return;
      }

      const data = snapshot.data();
      state.status = data.status;

      if (TERMINAL_STATES.has(data.status)) {
        releaseCall();
        clearIncomingInvitation();
        console.info(`Voice call ${data.status}:`, state.callId);
        setTerminalView();
        return;
      }

      if (state.role === "caller" && data.status === "accepted" && data.answer) {
        if (!state.remoteDescriptionSet) {
          state.remoteDescriptionSet = true;
          await state.peer.setRemoteDescription(data.answer);
          await flushRemoteCandidates(state);
        }
        setActiveView("Connecting…");
        return;
      }

      setActiveView(data.status === "ringing" ? "Calling…" : "Connecting…");
    })().catch(showCallError);
  }, showCallError);
}

function startExpiryTimer(state) {
  state.expiryTimer = window.setInterval(async () => {
    if (
      activeCall !== state ||
      state.status !== "ringing" ||
      state.markingMissed
    ) return;
    const expiry = getTimestampMillis(state.data.expiresAt);
    if (!expiry || Date.now() < expiry) return;

    state.markingMissed = true;
    try {
      await updateDoc(state.ref, {
        status: "missed",
        missedBy: currentUser.uid,
        missedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } catch (error) {
      if (activeCall === state) {
        releaseCall();
        hideCallDialog();
      }
      console.error("Could not mark the expired voice call as missed:", error);
      return;
    }

    if (activeCall === state) {
      releaseCall();
      hideCallDialog();
    }
  }, 1000);
}

function releaseCall() {
  if (!activeCall) return;
  const state = activeCall;
  activeCall = null;
  if (state.stopCall) state.stopCall();
  if (state.stopCandidates) state.stopCandidates();
  if (state.expiryTimer) window.clearInterval(state.expiryTimer);
  state.stream?.getTracks().forEach(track => track.stop());
  state.peer?.close();
  createCallDialog().remoteAudio.srcObject = null;
}

async function getAcceptedContactId(calleeId) {
  const contactQuery = query(
    collection(db, "contacts"),
    where("participants", "array-contains", currentUser.uid)
  );
  const snapshot = await getDocs(contactQuery);
  const contact = snapshot.docs.find(item => {
    const participants = item.data().participants;
    return Array.isArray(participants) && participants.includes(calleeId);
  });
  if (!contact) {
    throw new Error("Voice calls are available only with accepted contacts.");
  }
  return contact.id;
}

export async function startOutgoingVoiceCall(calleeId, calleeName) {
  if (!currentUser || !calleeId || calleeId === currentUser.uid) {
    throw new Error("Choose a valid accepted contact before calling.");
  }
  if (activeCall) throw new Error("You are already in a call.");
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
    throw new Error("Voice calling is not supported by this browser.");
  }
  if (!window.isSecureContext) {
    throw new Error("Voice calling requires a secure HTTPS connection.");
  }

  const contactId = await getAcceptedContactId(calleeId);
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const callRef = doc(collection(db, "voiceCalls"));
  const queuedCandidates = [];
  let canWriteCandidates = false;
  let peer;
  let callCreated = false;
  let state;
  try {
    peer = createPeer(stream, candidate => {
      if (canWriteCandidates) {
        saveCandidate(callRef.id, "callerCandidates", candidate)
          .catch(showCallError);
      } else {
        queuedCandidates.push(candidate);
      }
    });
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const expiresAt = new Date(Date.now() + RING_TIMEOUT_MS);
    await setDoc(callRef, {
      callerId: currentUser.uid,
      calleeId,
      participants: [currentUser.uid, calleeId],
      contactId,
      status: "ringing",
      offer: {
        type: peer.localDescription.type,
        sdp: peer.localDescription.sdp
      },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      expiresAt
    });
    callCreated = true;

    state = {
      callId: callRef.id,
      ref: callRef,
      role: "caller",
      peerName: calleeName || "SIMPLEXPING member",
      peer,
      stream,
      status: "ringing",
      data: { expiresAt },
      pendingRemoteCandidates: [],
      remoteDescriptionSet: false
    };
    activeCall = state;
    canWriteCandidates = true;
    listenToCall(state);
    listenForRemoteCandidates(state);
    startExpiryTimer(state);
    setActiveView("Calling…");

    for (const candidate of queuedCandidates) {
      await saveCandidate(callRef.id, "callerCandidates", candidate);
    }
  } catch (error) {
    if (activeCall?.ref === callRef) {
      releaseCall();
    } else {
      stream.getTracks().forEach(track => track.stop());
      peer?.close();
    }
    if (callCreated) {
      try {
        const latest = await getDoc(callRef);
        if (latest.exists() && latest.data().status === "ringing") {
          await updateDoc(callRef, {
            status: "cancelled",
            cancelledAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        } else if (latest.exists() && latest.data().status === "accepted") {
          await updateDoc(callRef, {
            status: "ended",
            endedBy: currentUser.uid,
            endedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
      } catch (cleanupError) {
        throw new Error(
          "The call setup failed and could not be cancelled. Please refresh before retrying.",
          { cause: cleanupError }
        );
      }
    }
    throw error;
  }
}

async function acceptIncomingCall() {
  if (!currentUser || !incomingCall || activeCall) {
    throw new Error("This call is no longer available.");
  }

  const { callId } = incomingCall;
  const callRef = doc(db, "voiceCalls", callId);
  const callSnapshot = await getDoc(callRef);
  if (!callSnapshot.exists()) {
    clearIncomingInvitation();
    hideCallDialog();
    throw new Error("This call is no longer available.");
  }

  const data = callSnapshot.data();
  if (
    data.calleeId !== currentUser.uid ||
    data.status !== "ringing" ||
    getTimestampMillis(data.expiresAt) <= Date.now()
  ) {
    clearIncomingInvitation();
    setTerminalView();
    return;
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const queuedCandidates = [];
  let canWriteCandidates = false;
  let peer;
  let state;
  try {
    peer = createPeer(stream, candidate => {
      if (canWriteCandidates) {
        saveCandidate(callId, "calleeCandidates", candidate)
          .catch(showCallError);
      } else {
        queuedCandidates.push(candidate);
      }
    });
    state = {
      callId,
      ref: callRef,
      role: "callee",
      peerName: incomingCall.name,
      peer,
      stream,
      status: "ringing",
      data,
      pendingRemoteCandidates: [],
      remoteDescriptionSet: true
    };
    activeCall = state;
    await peer.setRemoteDescription(data.offer);
    listenForRemoteCandidates(state);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    await updateDoc(callRef, {
      status: "accepted",
      answer: {
        type: peer.localDescription.type,
        sdp: peer.localDescription.sdp
      },
      acceptedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    state.status = "accepted";
    canWriteCandidates = true;
    clearIncomingInvitation();
    listenToCall(state);
    setActiveView("Connecting…");
    await flushRemoteCandidates(state);
    for (const candidate of queuedCandidates) {
      await saveCandidate(callId, "calleeCandidates", candidate);
    }
  } catch (error) {
    if (activeCall === state) {
      releaseCall();
    } else {
      stream.getTracks().forEach(track => track.stop());
      peer?.close();
    }
    if (state?.status === "accepted") {
      try {
        await updateDoc(callRef, {
          status: "ended",
          endedBy: currentUser.uid,
          endedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      } catch (cleanupError) {
        throw new Error(
          "Call setup failed and the call could not be ended. Please refresh.",
          { cause: cleanupError }
        );
      }
    }
    throw error;
  }
}

async function rejectIncomingCall() {
  if (!currentUser || !incomingCall) return;
  const { callId } = incomingCall;
  const ref = doc(db, "voiceCalls", callId);
  await updateDoc(ref, {
    status: "rejected",
    rejectedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  clearIncomingInvitation();
  setTerminalView();
}

async function endCurrentCall() {
  if (!activeCall || !currentUser) return;
  const state = activeCall;
  const update = state.status === "accepted"
    ? {
        status: "ended",
        endedBy: currentUser.uid,
        endedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      }
    : state.role === "caller"
      ? {
          status: "cancelled",
          cancelledAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }
      : {
          status: "rejected",
          rejectedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        };
  await updateDoc(state.ref, update);
}

function toggleMute() {
  if (!activeCall) return;
  const tracks = activeCall.stream.getAudioTracks();
  const enabled = tracks.some(track => track.enabled);
  tracks.forEach(track => {
    track.enabled = !enabled;
  });
  createCallDialog().mute.textContent =
    enabled ? "Unmute microphone" : "Mute microphone";
}

async function displayIncomingCall(callId, data) {
  const user = currentUser;
  if (
    !isValidIncomingCall(data, user) ||
    activeCall ||
    incomingCall?.callId === callId ||
    incomingCallLoadingId === callId
  ) return;
  incomingCallLoadingId = callId;
  try {
    const name = await getProfileName(data.callerId);
    const latestSnapshot = await getDoc(doc(db, "voiceCalls", callId));
    if (
      !latestSnapshot.exists() ||
      currentUser?.uid !== user.uid ||
      activeCall ||
      !isValidIncomingCall(latestSnapshot.data(), user)
    ) return;

    setIncomingView(callId, latestSnapshot.data(), name);
  } finally {
    incomingCallLoadingId = null;
  }
}

function handleIncomingCallListenerError(error) {
  if (error?.code === "permission-denied") {
    console.error(
      "Incoming voice-call listener permission denied. Firestore rules must allow the signed-in callee to query voiceCalls by calleeId.",
      error
    );
  } else {
    console.error("Incoming voice-call listener failed:", error);
  }

  if (!activeCall && !isValidIncomingCall(incomingCall?.data, currentUser)) {
    clearIncomingInvitation();
    hideCallDialog();
  }
}

function startIncomingCallListener(user) {
  const callsQuery = query(
    collection(db, "voiceCalls"),
    where("calleeId", "==", user.uid)
  );

  incomingCallsStop = onSnapshot(callsQuery, snapshot => {
    const callDocument = snapshot.docs.find(item => {
      return isValidIncomingCall(item.data(), user);
    });

    if (!callDocument) {
      if (!activeCall) {
        clearIncomingInvitation();
        hideCallDialog();
      }
      return;
    }

    displayIncomingCall(callDocument.id, callDocument.data())
      .catch(error => {
        console.error("Could not load a valid incoming voice call:", error);
      });
  }, handleIncomingCallListenerError);
}

async function loadCallFromUrl(user) {
  const callId = new URLSearchParams(window.location.search).get("callId");
  if (!callId || !/^[A-Za-z0-9_-]{1,128}$/.test(callId)) {
    showCallError(new Error("This call link is invalid or incomplete."));
    return;
  }

  const callSnapshot = await getDoc(doc(db, "voiceCalls", callId));
  if (!callSnapshot.exists()) {
    showCallError(new Error("This call is no longer available."));
    return;
  }

  const data = callSnapshot.data();
  if (
    data.calleeId !== user.uid ||
    data.status !== "ringing" ||
    getTimestampMillis(data.expiresAt) <= Date.now()
  ) {
    showCallError(new Error("This incoming call is no longer available."));
    return;
  }
  await displayIncomingCall(callId, data);
}

onAuthStateChanged(auth, user => {
  if (incomingCallsStop) incomingCallsStop();
  incomingCallsStop = null;

  if (activeCall) releaseCall();
  clearIncomingInvitation();
  currentUser = user;
  if (!user) {
    hideCallDialog();
    if (window.location.pathname.endsWith("/call.html")) {
      showCallError(new Error("Sign in to SIMPLEXPING to answer this call."));
    }
    return;
  }

  startIncomingCallListener(user);
  if (window.location.pathname.endsWith("/call.html")) {
    loadCallFromUrl(user).catch(showCallError);
  }
});

createCallDialog();
