<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Prepare Godown Pro index.html for OTP and modern theme</title>
  <style>
    body{font:16px system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#183f3c;background:#f3f6f5}
    main{background:white;border:1px solid #d9e4e1;border-radius:18px;padding:28px;box-shadow:0 12px 36px #0b252318}
    h1{font-size:24px;margin-top:0}p{line-height:1.6;color:#52645f}button{border:0;border-radius:10px;padding:12px 18px;background:#1f776f;color:white;font-weight:700;cursor:pointer}button:disabled{opacity:.5;cursor:wait}input{display:block;margin:16px 0}#status{margin-top:16px;white-space:pre-wrap}
  </style>
</head>
<body>
  <main>
    <h1>Prepare index.html for email OTP</h1>
    <p>Select your existing Godown Pro <code>index.html</code>. This local tool adds the visible “Forgot password?” button, loads <code>firebase-auth-bridge.js</code>, and links <code>modern-theme.css</code>. It preserves the rest of your page code and downloads a patched <code>index.html</code>.</p>
    <p>After downloading, move the new file into your Vercel project folder, replacing the old <code>index.html</code>. Keep a copy of the original first.</p>
    <input id="source" type="file" accept=".html,text/html">
    <button id="apply" type="button">Create patched index.html</button>
    <p id="status" role="status"></p>
  </main>
  <script>
    const input = document.getElementById('source');
    const button = document.getElementById('apply');
    const status = document.getElementById('status');

    button.addEventListener('click', async () => {
      const file = input.files && input.files[0];
      if (!file) {
        status.textContent = 'Choose the original index.html first.';
        return;
      }
      button.disabled = true;
      status.textContent = 'Preparing the file…';
      try {
        let html = await file.text();
        if (!/<html\b/i.test(html) || !/<\/body\s*>/i.test(html)) {
          throw new Error('The selected file does not look like a complete HTML page.');
        }

        if (!/\bid=["']authForgotPassword["']/i.test(html)) {
          const submitButton = /<button\b(?=[^>]*\bid=["']authSubmitBtn["'])[^>]*>/i.exec(html);
          if (!submitButton) throw new Error('Could not find the login submit button in index.html.');
          const forgotButton = '<button type="button" id="authForgotPassword" class="w-full text-right text-xs font-semibold text-emerald-700 hover:text-emerald-800 py-1">Forgot password?</button>\n                        ';
          html = html.slice(0, submitButton.index) + forgotButton + html.slice(submitButton.index);
        }

        const themeTag = '<link rel="stylesheet" href="./modern-theme.css">';
        if (!/href=["']\.\/modern-theme\.css["']/i.test(html)) {
          html = html.replace(/<\/head\s*>/i, themeTag + '\n</head>');
        }

        const bridgeTag = '<script type="module" src="./firebase-auth-bridge.js"><\/script>';
        if (!/src=["']\.\/firebase-auth-bridge\.js["']/i.test(html)) {
          html = html.replace(/<\/body\s*>/i, bridgeTag + '\n</body>');
        }

        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'index.html';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        status.textContent = 'Done. The patched index.html was downloaded. Keep it beside firebase-auth-bridge.js, firebase-config.js, and modern-theme.css.';
      } catch (error) {
        status.textContent = error.message || 'Could not prepare the page.';
      } finally {
        button.disabled = false;
      }
    });
  </script>
</body>
</html>
