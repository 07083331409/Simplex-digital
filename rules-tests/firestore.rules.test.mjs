import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from "@firebase/rules-unit-testing";
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where
} from "firebase/firestore";

const projectId = "demo-simplexping";
let testEnvironment;

before(async () => {
  const rules = await readFile(
    new URL("../firestore.rules.proposed", import.meta.url),
    "utf8"
  );

  testEnvironment = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules
    }
  });
});

after(async () => {
  await testEnvironment?.cleanup();
});

async function seedAcceptedContact(contactId = "contact-caller-receiver") {
  await testEnvironment.withSecurityRulesDisabled(async context => {
    const firestore = context.firestore();
    const createdAt = Timestamp.now();

    await setDoc(doc(firestore, "contactRequests", contactId), {
      senderId: "caller",
      receiverId: "receiver",
      status: "accepted",
      createdAt
    });

    await setDoc(doc(firestore, "contacts", contactId), {
      requestId: contactId,
      participants: ["caller", "receiver"],
      createdAt
    });
  });
}

function ringingCallData(contactId = "contact-caller-receiver") {
  return {
    callerId: "caller",
    calleeId: "receiver",
    participants: ["caller", "receiver"],
    contactId,
    status: "ringing",
    offer: {
      type: "offer",
      sdp: "v=0\r\na=voice-call-rules-test\r\n"
    },
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 45000)
  };
}

async function createRingingCall(callId) {
  const caller = testEnvironment.authenticatedContext("caller").firestore();
  await assertSucceeds(setDoc(
    doc(caller, "voiceCalls", callId),
    ringingCallData()
  ));
}

test("voice-call permissions and state transitions", async () => {
  await testEnvironment.clearFirestore();
  await seedAcceptedContact();

  const unauthenticated = testEnvironment.unauthenticatedContext().firestore();
  await assertFails(setDoc(
    doc(unauthenticated, "voiceCalls", "unauthenticated-call"),
    ringingCallData()
  ));

  await createRingingCall("accepted-call");
  const caller = testEnvironment.authenticatedContext("caller").firestore();
  const receiver = testEnvironment.authenticatedContext("receiver").firestore();
  const outsider = testEnvironment.authenticatedContext("outsider").firestore();

  await assertSucceeds(getDoc(doc(caller, "voiceCalls", "accepted-call")));
  await assertSucceeds(getDoc(doc(receiver, "voiceCalls", "accepted-call")));
  await assertFails(getDoc(doc(outsider, "voiceCalls", "accepted-call")));

  const incomingCalls = await assertSucceeds(getDocs(query(
    collection(receiver, "voiceCalls"),
    where("calleeId", "==", "receiver")
  )));
  assert.equal(incomingCalls.size, 1);
  await assertFails(getDocs(query(
    collection(outsider, "voiceCalls"),
    where("calleeId", "==", "receiver")
  )));

  await assertFails(setDoc(
    doc(caller, "voiceCalls", "invented-contact-call"),
    { ...ringingCallData("does-not-exist") }
  ));
  await assertFails(setDoc(
    doc(caller, "voiceCalls", "wrong-recipient-call"),
    {
      ...ringingCallData(),
      calleeId: "outsider",
      participants: ["caller", "outsider"]
    }
  ));
});

test("only the correct participant can accept, reject, cancel, or end", async () => {
  await testEnvironment.clearFirestore();
  await seedAcceptedContact();
  await createRingingCall("accept-call");

  const caller = testEnvironment.authenticatedContext("caller").firestore();
  const receiver = testEnvironment.authenticatedContext("receiver").firestore();
  const answer = {
    type: "answer",
    sdp: "v=0\r\na=voice-call-answer-test\r\n"
  };
  const acceptUpdate = {
    status: "accepted",
    answer,
    acceptedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  await assertFails(updateDoc(
    doc(caller, "voiceCalls", "accept-call"),
    acceptUpdate
  ));
  await assertSucceeds(updateDoc(
    doc(receiver, "voiceCalls", "accept-call"),
    acceptUpdate
  ));
  await assertSucceeds(updateDoc(
    doc(caller, "voiceCalls", "accept-call"),
    {
      status: "ended",
      endedBy: "caller",
      endedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }
  ));
  await assertFails(updateDoc(
    doc(receiver, "voiceCalls", "accept-call"),
    {
      status: "ringing",
      updatedAt: serverTimestamp()
    }
  ));

  await createRingingCall("reject-call");
  await assertFails(updateDoc(
    doc(caller, "voiceCalls", "reject-call"),
    {
      status: "rejected",
      rejectedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }
  ));
  await assertSucceeds(updateDoc(
    doc(receiver, "voiceCalls", "reject-call"),
    {
      status: "rejected",
      rejectedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }
  ));

  await createRingingCall("cancel-call");
  await assertFails(updateDoc(
    doc(receiver, "voiceCalls", "cancel-call"),
    {
      status: "cancelled",
      cancelledAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }
  ));
  await assertSucceeds(updateDoc(
    doc(caller, "voiceCalls", "cancel-call"),
    {
      status: "cancelled",
      cancelledAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }
  ));
});

test("candidate documents are limited to the matching participant side", async () => {
  await testEnvironment.clearFirestore();
  await seedAcceptedContact();
  await createRingingCall("candidate-call");

  const caller = testEnvironment.authenticatedContext("caller").firestore();
  const receiver = testEnvironment.authenticatedContext("receiver").firestore();
  const outsider = testEnvironment.authenticatedContext("outsider").firestore();

  const candidate = {
    candidate: "candidate:1 1 UDP 12345 192.0.2.1 5000 typ host",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "test",
    createdAt: serverTimestamp()
  };

  const callerCandidate = doc(
    caller,
    "voiceCalls",
    "candidate-call",
    "callerCandidates",
    "candidate-1"
  );
  const calleeCandidateByCaller = doc(
    caller,
    "voiceCalls",
    "candidate-call",
    "calleeCandidates",
    "candidate-1"
  );
  const calleeCandidate = doc(
    receiver,
    "voiceCalls",
    "candidate-call",
    "calleeCandidates",
    "candidate-1"
  );

  await assertSucceeds(setDoc(callerCandidate, candidate));
  await assertFails(setDoc(calleeCandidateByCaller, candidate));
  await assertSucceeds(setDoc(calleeCandidate, candidate));
  await assertSucceeds(getDoc(doc(
    receiver,
    "voiceCalls",
    "candidate-call",
    "callerCandidates",
    "candidate-1"
  )));
  await assertFails(getDoc(doc(
    outsider,
    "voiceCalls",
    "candidate-call",
    "callerCandidates",
    "candidate-1"
  )));
});
