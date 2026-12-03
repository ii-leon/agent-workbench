# Agent Workbench

واجهة دردشة لوكيل برمجي مستقل تعمل بـ Express + React/Vite، مع أدوات متصفح عبر Playwright وبيئة تنفيذ معزولة عبر Docker.

## تثبيت ب أمر واحد

بعد رفع المستودع على GitHub:

```bash
curl -fsSL https://raw.githubusercontent.com/ii-leon/agent-workbench/main/install.sh | sudo sh
```

السكربت يثبّت Node.js 22 وDocker/Compose وChromium الخاص بـ Playwright، يبني صورة `agent-sandbox:multilang`، يبني المشروع، ينشئ `.env` من `.env.example` و`data/` فارغين، ثم ينشئ خدمة systemd `agent-workbench`.

بعد التثبيت: `http://localhost:3001`. أول حساب يسجّل يصبح Admin. لا ترفع `.env` أو `data/` إلى GitHub.

## رفع التحديثات بسرعة

من داخل مجلد المشروع:

```bash
./push.sh "وصف التحديث"
```

أو:

```bash
npm run push -- "وصف التحديث"
```

السكربت يعمل `pull --rebase` ثم يضيف كل التغييرات ويعمل commit ويدفع إلى `origin/main`. إذا لم يوجد تغييرات لن يفعل شيئًا.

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

إذا ظهر أي token في محادثة أو سجل، ألغِه وأنشئ واحدًا جديدًا بصلاحية `Contents: Read and write` فقط على هذا المستودع.
