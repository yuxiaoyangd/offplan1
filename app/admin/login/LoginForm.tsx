"use client";

import Image from "next/image";
import Link from "next/link";
import { useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import styles from "../auth.module.css";

const CODE_LENGTH = 6;

function normalizeDigits(value: string) {
  return value.normalize("NFKC").replace(/\D/g, "");
}

export default function LoginForm({ nextPath }: { nextPath: string }) {
  const [digits, setDigits] = useState<string[]>(() => Array(CODE_LENGTH).fill(""));
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const pendingFocus = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const code = digits.join("");
  const complete = digits.every((digit) => /^\d$/.test(digit));

  function focusDigit(index: number) {
    const input = inputs.current[Math.max(0, Math.min(CODE_LENGTH - 1, index))];
    input?.focus();
    input?.select();
  }

  useLayoutEffect(() => {
    if (pendingFocus.current !== null) {
      focusDigit(pendingFocus.current);
      pendingFocus.current = null;
    }
  }, [digits]);

  function fillDigits(index: number, value: string) {
    const incoming = normalizeDigits(value).slice(0, CODE_LENGTH);
    setMessage("");
    if (!incoming) {
      setDigits((current) => current.map((digit, position) => position === index ? "" : digit));
      return;
    }
    // A complete pasted/autofilled code replaces all six slots, regardless of
    // which slot is focused. Shorter pastes fill from the current slot onward.
    const start = incoming.length === CODE_LENGTH ? 0 : index;
    pendingFocus.current = start + incoming.length;
    setDigits((current) => current.map((digit, position) => {
      const offset = position - start;
      return offset >= 0 && offset < incoming.length ? incoming[offset] : digit;
    }));
  }

  function pasteCode(event: ClipboardEvent<HTMLInputElement>, index: number) {
    event.preventDefault();
    const text = event.clipboardData.getData("text").normalize("NFKC");
    // Also accept the full robot reply, e.g. "offplan 验证码：012345，五分钟内有效。".
    const value = text.match(/\d{6}/)?.[0] || normalizeDigits(text);
    if (value) fillDigits(index, value);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      const target = event.key === "Backspace" && !digits[index] ? Math.max(0, index - 1) : index;
      pendingFocus.current = target;
      setDigits((current) => current.map((digit, position) => position === target ? "" : digit));
      setMessage("");
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      focusDigit(index + (event.key === "ArrowLeft" ? -1 : 1));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusDigit(event.key === "Home" ? 0 : CODE_LENGTH - 1);
    }
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !complete) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message || "登录失败，请稍后重试");
        return;
      }
      window.location.replace(nextPath);
    } catch {
      setMessage("连接失败，请检查网络后重试");
    } finally {
      setBusy(false);
    }
  }

  return <main className={styles.loginPage}>
    <div className={styles.loginShell}>
    <header className={styles.loginHeader}>
      <Link href="/" className={styles.siteName} aria-label="返回 offplan 首页">
        <span className={styles.siteWordmark}>offplan</span>
        <span className={styles.siteDot} aria-hidden="true" />
      </Link>
      <span className={styles.portalBadge}>管理后台登录</span>
    </header>
    <section className={styles.card} aria-labelledby="login-title">
      <figure className={styles.robotGuide}>
        <figcaption className={styles.guideCopy}>
          <h1 id="login-title">请输入验证码</h1>
          <ol className={styles.steps}>
            <li><span className={styles.stepNumber}>1 .</span><span>通过企微扫一扫</span></li>
            <li><span className={styles.stepNumber}>2 .</span><span>给企微机器人洛洛发送 <strong>“验证码”</strong></span></li>
          </ol>
        </figcaption>
        <Image src="/images/wecom-robot-qr.png" width={176} height={176}
          alt="洛洛企微机器人二维码" priority unoptimized />
      </figure>
      <form className={styles.form} onSubmit={login}>
        <fieldset className={styles.codeGroup} disabled={busy}>
          <legend className={styles.srOnly}>6 位数字验证码</legend>
          {digits.map((digit, index) => (
            <input key={index} ref={(element) => { inputs.current[index] = element; }}
              className={styles.digit} name={`code-${index + 1}`} type="text" inputMode="numeric"
              autoComplete={index === 0 ? "one-time-code" : "off"} pattern="[0-9]" maxLength={CODE_LENGTH}
              required value={digit} aria-label={`验证码第 ${index + 1} 位`} aria-invalid={Boolean(message)}
              aria-describedby={message ? "login-error" : undefined}
              onFocus={(event) => event.currentTarget.select()}
              onClick={(event) => event.currentTarget.select()}
              onChange={(event) => fillDigits(index, event.target.value)}
              onPaste={(event) => pasteCode(event, index)}
              onKeyDown={(event) => handleKeyDown(event, index)} />
          ))}
        </fieldset>
        {message ? <p id="login-error" className={styles.error} role="alert">{message}</p> : null}
        <button className={`btn-primary ${styles.submit}`} type="submit" disabled={busy || !complete}>
          {busy ? "正在验证…" : "登录"}
        </button>
      </form>
    </section>
    </div>
  </main>;
}
