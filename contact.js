// Deskweather site: the support form. Sends the message through Web3Forms, which
// emails it to the inbox the form's access key belongs to.
(() => {
  "use strict";

  const form = document.getElementById("contact");
  if (!form) return;
  const status = form.querySelector(".contact__status");
  const button = form.querySelector("button[type=submit]");
  const ENDPOINT = "https://api.web3forms.com/submit";

  function show(text, tone) {
    status.textContent = text;
    status.dataset.tone = tone || "";
  }

  // Names the first field that isn't filled in right, or null.
  function problem() {
    const email = form.elements.email;
    const message = form.elements.message;
    if (!email.value.trim()) return [email, "Please add your email, so we can reply."];
    if (!email.checkValidity()) return [email, "That email doesn't look right."];
    if (!message.value.trim()) return [message, "Please write a message."];
    return null;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const wrong = problem();
    if (wrong) {
      show(wrong[1], "error");
      wrong[0].focus();
      return;
    }
    const key = form.dataset.accessKey;
    if (!key) {
      show("The form isn't set up yet. Please open an issue on GitHub instead.", "error");
      return;
    }

    const name = form.elements.name.value.trim();
    const email = form.elements.email.value.trim();
    const payload = {
      access_key: key,
      subject: `Deskweather support${name ? `: ${name}` : ""}`,
      from_name: "Deskweather Website",
      name: name || "Not given",
      email,
      message: form.elements.message.value.trim(),
    };
    if (form.elements.botcheck.checked) payload.botcheck = true;

    button.disabled = true;
    show("Sending…");
    let answered = false;
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      answered = true;
      const reply = await response.json().catch(() => ({}));
      if (!response.ok || !reply.success) throw new Error(reply.message || `HTTP ${response.status}`);
      form.reset();
      show(`Thanks! Your message is on its way. We'll reply to ${email}.`, "done");
    } catch {
      show(answered
        ? "Couldn't send your message right now. Please try again later, or open an issue on GitHub."
        : "Couldn't send your message. Check your connection and try again.", "error");
    } finally {
      button.disabled = false;
    }
  });
})();
