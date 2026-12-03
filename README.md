# Agent Workbench

واجهة دردشة لوكيل برمجي مستقل تعمل بـ Express + React/Vite، مع أدوات متصفح عبر Playwright وبيئة تنفيذ معزولة عبر Docker.

## تثبيت ب أمر واحد

بعد رفع المستودع على GitHub:

```bash
curl -fsSL -H "Accept: application/vnd.github.raw+json" https://api.github.com/repos/ii-leon/agent-workbench/contents/install.sh?ref=main | sudo sh
```

**إذا فشل الأوَّل** (بسببcache أو أي سبب آخر)، جرب الأمر البديل:

```bash
sudo sh -c "$(curl -fsSL -H 'Accept: application/vnd.github.raw+json' \
https://api.github.com/repos/ii-leon/agent-workbench/contents/install.sh?ref=main)"
```
السكربت يثبّت Node.js 22 وDocker/Compose وChromium الخاص بـ Playwright، يبني صورة `agent-sandbox:multilang`، يبني المشروع، ينشئ `.env` من `.env.example` و`data/` فارغين، ثم ينشئ خدمة systemd `agent-workbench`.

بعد التثبيت: `http://localhost:3001`. أول حساب يسجّل يصبح Admin. لا ترفع `.env` أو `data/` إلى GitHub.

## تشغيل يدوي

```bash
npm ci
npx playwright install --with-deps chromium
docker build -t agent-sandbox:multilang .
npm run build
npm start
```

## الإعدادات

انسخ `.env.example` إلى `.env` ثم أضف مفاتيحك محليًا فقط. المتغيرات المهمة:

- `PORT=3001`
- `WORKSPACE_ROOT=/workspace`
- `DEFAULT_PROVIDER=anthropic`
- `APPROVAL_MODE=always`
- `CHROME_PATH` اختياري؛ الافتراضي `/usr/bin/google-chrome` ثم يرجع إلى Chromium الخاص بـ Playwright.

## الخدمة

```bash
systemctl status agent-workbench
systemctl restart agent-workbench
```

## ملاحظة أمنية

لا تضع التوكن داخل مجلد المشروع. إذا ظهر أي token في محادثة أو سجل، ألغِه وأنشئ واحدًا جديدًا بصلاحية `Contents: Read and write` فقط على هذا المستودع.
