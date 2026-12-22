// ==================== دیپلوی Worker روی کلودفلر ====================

async function buildDeploy(env, a) {
  const cred = await getCredential(env, a.service);
  if (!cred) return { error: `سرویس «${a.service}» متصل نیست. اول /connect cloudflare https://api.cloudflare.com/client/v4 توکن` };
  const base = new URL(cred.base_url);
  if (base.hostname !== "api.cloudflare.com") return { error: "deploy_worker فقط با سرویس کلودفلر (api.cloudflare.com) کار می‌کند." };

  const account = String(a.account_id || "").trim();
  const name = String(a.name || "").trim().toLowerCase();
  const code = typeof a.code === "string" ? a.code.trim() : "";
  if (!/^[a-f0-9]{32}$/.test(account)) return { error: "account_id باید ۳۲ کاراکتر هگز باشد. با GET /accounts پیدایش کن." };
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(name)) return { error: "نام Worker باید ۳ تا ۴۰ حرف کوچک انگلیسی/عدد/خط‌تیره باشد." };
  const selfWorkerName = String(env.SELF_WORKER_NAME || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").split(/[./]/)[0];
  if (selfWorkerName && name === selfWorkerName) return { error: "این نام، Worker خودِ ربات است و نباید بازنویسی شود." };
  if (!code) return { error: "کد Worker پیدا نشد؛ باید داخل بلوک ```js بعد از خط ابزار باشد." };
  if (code.length > 100000) return { error: "کد خیلی بزرگ است." };
  if (!/export\s+default/.test(code)) return { error: "کد باید یک Worker ماژولی با export default باشد." };
  return { cred, base: base.origin + base.pathname.replace(/\/$/, ""), service: String(a.service).toLowerCase(), account, name, code };
}

async function cfFetch(env, d, path, init = {}) {
  const secret = await decryptSecret(env, d.cred.secret_enc);
  const res = await fetch(d.base + path, {
    ...init,
    redirect: "manual",
    headers: { [d.cred.header]: `${d.cred.prefix}${secret}`, "User-Agent": "telegram-ai-agent", ...(init.headers || {}) }
  });
  let text = await res.text();
  if (secret.length >= 6) text = text.split(secret).join("[REDACTED]");
  return { status: res.status, text };
}

async function requestDeployApproval(env, chatId, userText, d) {
  let exists = false;
  try { exists = (await cfFetch(env, d, `/accounts/${d.account}/workers/scripts/${d.name}`)).status === 200; } catch {}

  // کد کامل را برای بررسی نشان بده (تأیید بدون دیدن کد بی‌معنی است)
  await send(env, chatId, `📄 کدی که قرار است منتشر شود (${d.code.length} کاراکتر):\n\n${d.code}`);

  const id = await createPending(env, chatId, "deploy", {
    service: d.service, account_id: d.account, name: d.name, code: d.code
  });
  const warn = exists ? "\n⚠️ یک Worker با این نام از قبل وجود دارد و جایگزین می‌شود!" : "";
  const text = `🔐 تأیید دیپلوی\nWorker: ${d.name}\nحساب: ${d.account.slice(0, 6)}…${warn}\n\nکد بالا را بررسی کردی؟ منتشر کنم؟`;
  await saveMessage(env, chatId, "assistant", `(منتظر تأیید کاربر برای دیپلوی ${d.name})\n${LEARN_MARK} {}`);
  return { text, markup: buttons(id, "🚀 منتشر کن", "❌ رد") };
}

async function execDeploy(env, d) {
  const ok = (msg) => `✅ ${msg}`;
  try {
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify({
      main_module: "worker.js",
      compatibility_date: new Date().toISOString().slice(0, 10)
    })], { type: "application/json" }), "metadata.json");
    form.append("worker.js", new Blob([d.code], { type: "application/javascript+module" }), "worker.js");

    const up = await cfFetch(env, d, `/accounts/${d.account}/workers/scripts/${d.name}`, { method: "PUT", body: form });
    await audit(env, d.service, "PUT", `cloudflare:worker/${d.name}`, up.status, true);
    if (up.status < 200 || up.status >= 300) return `آپلود ناموفق (HTTP ${up.status}):\n${up.text.slice(0, 600)}`;

    const sd = await cfFetch(env, d, `/accounts/${d.account}/workers/scripts/${d.name}/subdomain`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: true })
    });
    await audit(env, d.service, "POST", `cloudflare:worker/${d.name}/subdomain`, sd.status, true);

    const acc = await cfFetch(env, d, `/accounts/${d.account}/workers/subdomain`);
    let sub = null;
    try { sub = JSON.parse(acc.text)?.result?.subdomain || null; } catch {}
    if (!sub) {
      return ok(`Worker «${d.name}» آپلود شد، ولی زیردامنه‌ی workers.dev حساب پیدا نشد. ` +
        "در داشبورد کلودفلر ← Workers & Pages یک زیردامنه بساز، بعد دوباره دیپلوی کن.");
    }
    return ok(`Worker «${d.name}» منتشر شد: https://${d.name}.${sub}.workers.dev` +
      (sd.status >= 300 ? `\n(توجه: فعال‌سازی workers.dev پاسخ ${sd.status} داد)` : "") +
      "\nممکن است تا چند ثانیه طول بکشد تا بالا بیاید.");
  } catch (e) {
    return "خطا در دیپلوی: " + e.message;
  }
}

async function audit(env, service, method, url, status, approved) {
  await env.DB.prepare("INSERT INTO audit (ts, service, method, url, status, approved) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(Date.now(), service, method, String(url).slice(0, 300), status, approved ? 1 : 0).run();
}

