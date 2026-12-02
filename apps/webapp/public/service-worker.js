// -----------------------------------------------------------------------------
// Service Worker Extension for Docs.plus
// Handles: Share target, Push notifications, Push subscription rotation
// Version: 2.5.0 - Imported by Workbox sw.js via importScripts
// (Workbox owns SKIP_WAITING and clients.claim() — no duplicate listeners here.)
// -----------------------------------------------------------------------------

console.info("[SW Extension] Push notification handlers loaded");

// Share target: Android posts a shared file to /receive (manifest share_target).
// A page cannot read a POST body, so the worker keeps the file in Cache Storage and
// redirects to GET /receive. Every other request falls through to Workbox untouched.
const SHARE_CACHE = "docsplus-share-target";
const SHARE_KEY = "/__docsplus/shared-file";

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "POST") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname !== "/receive") return;
  event.respondWith(stashSharedFile(request));
});

async function stashSharedFile(request) {
  const back = (query) =>
    Response.redirect(new URL(`/receive?${query}`, self.location.origin).href, 303);
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return back("retry=1");
    const cache = await caches.open(SHARE_CACHE);
    await cache.put(
      SHARE_KEY,
      new Response(file, {
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          // Header values must be ByteStrings; a file name can hold any character.
          "X-Share-Name": encodeURIComponent(file.name),
          "X-Share-Id": `${Date.now()}`,
        },
      })
    );
    return back("shared=1");
  } catch (error) {
    console.error("[SW Extension] Could not keep the shared file", error);
    return back("retry=1");
  }
}

// -----------------------------------------------------------------------------
// Push Notification Handlers
// -----------------------------------------------------------------------------

/**
 * Build notification title based on type and sender.
 * @param {string} type
 * @param {string} senderName
 * @returns {string}
 */
function buildNotificationTitle(type, senderName) {
  const name = senderName || "Someone";

  switch (type) {
    case "mention":
      return `${name} mentioned you`;
    case "reply":
      return `${name} replied to you`;
    case "reaction":
      return `${name} reacted to your message`;
    case "direct_message":
      return `Message from ${name}`;
    case "message":
    case "channel_event":
      return `${name} sent a message`;
    case "invitation":
      return `${name} invited you`;
    // These two can come with no sender, so the title leaves the name out.
    case "content_change":
      return "A document you follow changed";
    case "system_alert":
      return "Account notice";
    default:
      return "New notification";
  }
}

/**
 * Build notification body/preview text.
 * @param {object} data
 * @returns {string}
 */
function buildNotificationBody(data) {
  if (data.message_preview) {
    const maxLength = 100;
    if (data.message_preview.length > maxLength) {
      return data.message_preview.substring(0, maxLength) + "...";
    }
    return data.message_preview;
  }

  switch (data.type) {
    case "mention":
      return "You were mentioned in a conversation";
    case "reply":
      return "You have a new reply";
    case "reaction":
      return data.reaction_emoji || "👍";
    case "invitation":
      return "You have a new invitation";
    default:
      return "";
  }
}

/**
 * Mirror unread count onto the installed PWA icon from background pushes.
 * Never throws in browsers without Badging API support.
 */
async function updateBadgeFromPush(data) {
  try {
    if (!self.navigator || typeof self.navigator.setAppBadge !== "function") return;
    if (typeof data.unread_count === "number" && Number.isFinite(data.unread_count)) {
      if (data.unread_count > 0) {
        await self.navigator.setAppBadge(Math.floor(data.unread_count));
      } else if (typeof self.navigator.clearAppBadge === "function") {
        await self.navigator.clearAppBadge();
      }
      return;
    }
    // Indeterminate badge dot when payload omits exact count.
    await self.navigator.setAppBadge();
  } catch {
    // Best effort on background push.
  }
}

/** Close any other open OS notifications for the same channel when one is clicked. */
async function closeStaleChannelNotifications(channelId) {
  if (!channelId || typeof self.registration.getNotifications !== "function") return;
  try {
    const list = await self.registration.getNotifications();
    for (const item of list) {
      const itemData = item.data || {};
      if (
        itemData.channel_id === channelId ||
        (typeof itemData.url === "string" && itemData.url.includes(`chatroom=${channelId}`))
      ) {
        item.close();
      }
    }
  } catch {
    // Best effort cleanup.
  }
}

// Handle incoming push notifications
self.addEventListener("push", (event) => {
  // Chrome and Android can revoke the subscription when a push shows nothing,
  // so a bad or empty payload still shows a generic notification.
  let data = {};
  try {
    const parsed = event.data?.json();
    if (parsed && typeof parsed === "object") data = parsed;
  } catch (error) {
    console.warn("[SW Extension] Bad push payload, showing a generic notification", error);
  }

  const title = buildNotificationTitle(data.type, data.sender_name);

  // Use notification_id as tag so each notification is unique on iOS.
  // iOS Safari does NOT support `renotify` — using a generic tag like "mention"
  // would cause each new mention to silently replace the previous one.
  const tag = data.notification_id || `${data.type || "notif"}-${Date.now()}`;

  const notificationData = {
    url: data.action_url || "/",
    notification_id: data.notification_id,
    channel_id: data.channel_id || null,
  };

  const options = {
    body: buildNotificationBody(data),
    icon: data.sender_avatar || "/icons/android-chrome-192x192.png",
    badge: "/icons/badge-monochrome-72x72.png",
    tag,
    renotify: true,
    requireInteraction: false,
    data: notificationData,
  };

  // Chain a minimal fallback for iOS 16.4+ where remote icons or extended options can reject.
  const showPromise = self.registration.showNotification(title, options).catch((error) => {
    console.warn("[SW Extension] showNotification failed, retrying minimal fallback", error);
    return self.registration.showNotification(title, {
      body: options.body,
      tag,
      data: notificationData,
    });
  });

  event.waitUntil(Promise.all([showPromise, updateBadgeFromPush(data)]));
});

// Handle browser-initiated push subscription rotation
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const key = event.oldSubscription?.options?.applicationServerKey;
        if (key && self.registration?.pushManager) {
          await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: key,
          });
        }
        const clientList = await clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin)) {
            client.postMessage({ type: "PUSH_SUBSCRIPTION_CHANGED" });
          }
        }
      } catch (error) {
        console.warn("[SW Extension] pushsubscriptionchange recovery deferred to next load", error);
      }
    })()
  );
});

// Handle notification click
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const payloadData = event.notification.data || {};
  const channelId = payloadData.channel_id || null;

  // action_url comes from the payload, so only a same-origin path may open.
  let url = "/";
  try {
    const target = new URL(payloadData.url || "/", self.location.origin);
    if (target.origin === self.location.origin) url = target.href;
  } catch {}

  event.waitUntil(
    Promise.all([
      closeStaleChannelNotifications(channelId),
      clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin) && "focus" in client) {
            client.focus();
            client.postMessage({
              type: "NOTIFICATION_CLICK",
              url,
              notification_id: payloadData.notification_id,
              channel_id: channelId,
            });
            return;
          }
        }
        // Open new window if none exists. It gets no postMessage, so the id goes in the
        // URL. The page marks it read once the session exists.
        if (clients.openWindow) {
          const notificationId = payloadData.notification_id;
          if (!notificationId) return clients.openWindow(url);
          const target = new URL(url, self.location.origin);
          target.searchParams.set("notification_id", String(notificationId));
          return clients.openWindow(target.href);
        }
      }),
    ])
  );
});

// Handle notification close (reserved for future telemetry)
self.addEventListener("notificationclose", () => {});
