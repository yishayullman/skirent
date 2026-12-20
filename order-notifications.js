// Owner-only controls, called after the ordinary admin login.
const ORDER_PUSH_API = '/api/order-notifications';
const ORDER_PUSH_COPY = {
  he: {
    install: 'באייפון (iOS 16.4 ומעלה): הוסף את סקירנט למסך הבית, פתח אותו מהסמל והתחבר שוב לניהול.',
    off: 'לא מופעל במכשיר הזה. אפשר להפעיל לטלפון אחד; הפעלה במכשיר אחר תחליף את הקודם.',
    on: 'התראות מופעלות במכשיר הזה. כדאי לבדוק אותן עם התראת ניסיון.',
    failure: 'הפעולה לא הושלמה. בדוק שההתראות מותרות בהגדרות האייפון ונסה שוב.',
    loading: 'בודק אם אפשר להפעיל התראות…',
    denied: 'לא ניתנה הרשאה להתראות. אפשר לשנות זאת בהגדרות ההתראות באייפון.',
    testSent: 'התראת הניסיון הועברה לשירות ההתראות. בדוק אם היא הופיעה בטלפון.',
  },
  en: {
    install: 'On iPhone (iOS 16.4 or later): add Skirent to your Home Screen, open it from its icon, then sign back into admin.',
    off: 'Alerts are off on this device. Turning them on here replaces any other enrolled phone.',
    on: 'Alerts are on for this device. Try a test notification.',
    failure: 'This did not complete. Check the iPhone notification settings and try again.',
    loading: 'Checking notification availability…',
    denied: 'Notifications were not allowed. You can change this in your iPhone notification settings.',
    testSent: 'The test was passed to the notification service. Check whether it appeared on your phone.',
  },
};
let orderPushRegistration, orderPushKey, orderPushSub;
let orderPushBusy = false;

function pushUI(status, actions = {}) {
  const panel = document.getElementById('admin-order-push');
  if (!panel) return;
  panel.hidden = !status;
  if (!status) return;
  document.getElementById('admin-order-push-state').textContent = (ORDER_PUSH_COPY[currentLang] || ORDER_PUSH_COPY.he)[status];
  for (const name of ['enable', 'test', 'disable']) {
    const b = document.getElementById(`admin-order-push-${name}`);
    b.hidden = !actions[name];
    b.disabled = orderPushBusy;
  }
}

function installedApplePush() {
  return (navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches)
    && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

async function pushRequest(body) {
  if (!isAdminAuthenticated || !adminPassword) throw new Error('admin_required');
  const headers = { 'X-Admin-Password': adminPassword };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(ORDER_PUSH_API, { method: body ? 'POST' : 'GET', headers, cache: 'no-store', body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`push_${res.status}`);
  return res.json();
}

async function refreshOrderPushControls() {
  orderPushRegistration = orderPushKey = orderPushSub = null;
  pushUI(null);
  try {
    const info = await pushRequest();
    if (!isAdminAuthenticated) return;
    if (!installedApplePush()) return pushUI('install');
    if (Notification.permission === 'denied') return pushUI('denied');
    pushUI('loading');
    orderPushRegistration = await navigator.serviceWorker.ready;
    const s = info.publicKey.replace(/-/g, '+').replace(/_/g, '/');
    orderPushKey = Uint8Array.from(atob(s + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
    orderPushSub = await orderPushRegistration.pushManager.getSubscription();
    const here = orderPushSub && (await pushRequest({ action: 'status', endpoint: orderPushSub.endpoint })).enrolledHere;
    pushUI(here ? 'on' : 'off', here ? { test: true, disable: true } : { enable: true });
  } catch (err) {
    // When disabled/unconfigured there is deliberately no control to activate.
    pushUI(err.message === 'push_404' || err.message === 'push_401' ? null : 'failure');
  }
}

async function enableOrderPush() {
  if (orderPushBusy || !orderPushRegistration || !orderPushKey || !isAdminAuthenticated) return;
  orderPushBusy = true;
  pushUI('loading');
  let newlyCreated;
  try {
    // Called directly from a tap with the registration and public key already ready.
    const sub = orderPushSub || (newlyCreated = await orderPushRegistration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: orderPushKey }));
    await pushRequest({ action: 'enroll', subscription: sub.toJSON() });
    orderPushSub = sub;
    orderPushBusy = false;
    pushUI('on', { test: true, disable: true });
  } catch (err) {
    if (newlyCreated && err.message === 'push_400') await newlyCreated.unsubscribe().catch(() => {});
    orderPushBusy = false;
    pushUI(Notification.permission === 'denied' ? 'denied' : 'failure', Notification.permission === 'denied' ? {} : { enable: true });
  }
}

async function updateOrderPush(action) {
  if (orderPushBusy || !orderPushSub || !isAdminAuthenticated || !['test', 'disable'].includes(action)) return;
  orderPushBusy = true;
  pushUI('loading');
  try {
    await pushRequest({ action, endpoint: orderPushSub.endpoint });
    if (action === 'disable') {
      await orderPushSub.unsubscribe().catch(() => {});
      orderPushSub = null;
    }
    orderPushBusy = false;
    pushUI(action === 'test' ? 'testSent' : 'off', action === 'test' ? { test: true, disable: true } : { enable: true });
  } catch {
    orderPushBusy = false;
    pushUI('failure', { test: true, disable: true });
  }
}
