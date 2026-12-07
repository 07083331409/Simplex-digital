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
  deleteDoc,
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

test("expired calls can be marked missed but call documents cannot be deleted", async () => {
  await testEnvironment.clearFirestore();
  await seedAcceptedContact();
  await createRingingCall("expired-call");

  const caller = testEnvironment.authenticatedContext("caller").firestore();
  const callee = testEnvironment.authenticatedContext("receiver").firestore();
  const outsider = testEnvironment.authenticatedContext("outsider").firestore();
  const callRef = doc(caller, "voiceCalls", "expired-call");
  const missedUpdate = {
    status: "missed",
    missedBy: "caller",
    missedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  await assertFails(updateDoc(callRef, missedUpdate));

  await testEnvironment.withSecurityRulesDisabled(async context => {
    await updateDoc(doc(context.firestore(), "voiceCalls", "expired-call"), {
      expiresAt: Timestamp.fromMillis(Date.now() - 1000)
    });
  });

  await assertFails(updateDoc(
    doc(outsider, "voiceCalls", "expired-call"),
    missedUpdate
  ));
  await assertSucceeds(updateDoc(callRef, missedUpdate));
  await assertFails(deleteDoc(doc(callee, "voiceCalls", "expired-call")));
});

test("chat media requires this project's matching Cloudinary delivery URL", async () => {
  await testEnvironment.clearFirestore();

  await testEnvironment.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "conversations", "caller_receiver"), {
      participants: ["caller", "receiver"],
      updatedAt: Timestamp.now()
    });
  });

  const caller = testEnvironment.authenticatedContext("caller").firestore();
  const message = {
    senderId: "caller",
    text: "",
    type: "image",
    createdAt: serverTimestamp(),
    mediaUrl:
      "https://res.cloudinary.com/ewzaj6yw/image/upload/v1/simplexping/chat-media/test.jpg",
    fileName: "test.jpg",
    fileSize: 1024,
    isChatMedia: true,
    cloudinaryAssetId: "asset-test-123",
    cloudinaryPublicId: "simplexping/chat-media/test",
    cloudinaryResourceType: "image",
    cloudinaryAssetFolder: "simplexping/chat-media"
  };

  await assertSucceeds(setDoc(
    doc(caller, "conversations", "caller_receiver", "messages", "valid-media"),
    message
  ));
  await assertFails(setDoc(
    doc(caller, "conversations", "caller_receiver", "messages", "wrong-host"),
    {
      ...message,
      mediaUrl: "https://attacker.example/image/upload/test.jpg"
    }
  ));
  await assertFails(setDoc(
    doc(caller, "conversations", "caller_receiver", "messages", "wrong-resource"),
    {
      ...message,
      mediaUrl:
        "https://res.cloudinary.com/ewzaj6yw/video/upload/v1/simplexping/chat-media/test.jpg"
    }
  ));
});
