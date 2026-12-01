importScripts(
  "https://www.gstatic.com/firebasejs/12.4.0/firebase-app-compat.js"
);
importScripts(
  "https://www.gstatic.com/firebasejs/12.4.0/firebase-messaging-compat.js"
);

const APP_BASE_PATH = "/Simplex-digital/";
const APP_ENTRY_PATH = `${APP_BASE_PATH}dashboard.html`;

const firebaseConfig = {
  apiKey: "AIzaSyBqbUqlgPpDK3rcGp9ON1uArN_PYUre1rY",
  authDomain: "simplexping.firebaseapp.com",
  projectId: "simplexping",
  storageBucket: "simplexping.firebasestorage.app",
  messagingSenderId: "1041240168478",
  appId: "1:1041240168478:web:3501f8a1fc1b093ae9760f",
  measurementId: "G-3S3M0DDDDR"
};

firebase.initializeApp(firebaseConfig);

const appRootUrl = new URL(APP_BASE_PATH, self.location.origin).href;
const appUrl = new URL(APP_ENTRY_PATH, self.location.origin).href;

self.addEventListener("notificationclick", (event) => {
  event.stopImmediatePropagation();
  event.notification.close();

  const notificationData = event.notification.data || {};
  const callId = typeof notificationData.callId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(notificationData.callId)
    ? notificationData.callId
    : null;
  const targetUrl = callId
    ? new URL(
        `${APP_BASE_PATH}call.html?callId=${encodeURIComponent(callId)}`,
        self.location.origin
      ).href
    : appUrl;

  event.waitUntil(
    self.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    }).then(async (windowClients) => {
      const appClient = windowClients.find((client) =>
        client.url.startsWith(appRootUrl)
      );

      if (appClient) {
        await appClient.navigate(targetUrl);
        return appClient.focus();
      }

      return self.clients.openWindow(targetUrl);
    })
  );
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  if (payload.notification) return;

  const data = payload.data || {};
  if (data.type !== "incoming_call") return;

  const callId = typeof data.callId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(data.callId)
    ? data.callId
    : null;
  if (!callId) return;
  const callType = data.callType === "video" ? "video" : "voice";

  return self.registration.showNotification("Incoming SIMPLEXPING call", {
    body: `Incoming ${callType} call`,
    icon: `${APP_BASE_PATH}images/icon-192.png`,
    tag: `simplexping-call-${callId}`,
    renotify: false,
    data: { callId, type: "incoming_call" }
  });
});
