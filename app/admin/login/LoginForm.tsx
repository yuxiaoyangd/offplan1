"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import styles from "../auth.module.css";

const CODE_LENGTH = 6;

function normalizeDigits(value: string) {
  return value.normalize("NFKC").replace(/\D/g, "");
}

export default function LoginForm({ nextPath, qrSrc, iconSrc }: {
  nextPath: string;
  qrSrc: string;
  iconSrc: string;
}) {
  const [digits, setDigits] = useState<string[]>(() => Array(CODE_LENGTH).fill(""));
  const formRef = useRef<HTMLFormElement | null>(null);
  const submitting = useRef(false);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const pendingFocus = useRef<number | null>(null);
  const robotInfoTrigger = useRef<HTMLButtonElement | null>(null);
  const robotInfoPanel = useRef<HTMLElement | null>(null);
  const [robotInfoOpen, setRobotInfoOpen] = useState(true);
  const [qrFailed, setQrFailed] = useState(false);
  const [qrRetry, setQrRetry] = useState(0);
  const [phase, setPhase] = useState<"idle" | "verifying" | "redirecting">("idle");
  const [message, setMessage] = useState("");
  const busy = phase !== "idle";
  const code = digits.join("");
  const complete = digits.every((digit) => /^\d$/.test(digit));

  function focusDigit(index: number) {
    const input = inputs.current[Math.max(0, Math.min(CODE_LENGTH - 1, index))];
    input?.focus();
    input?.select();
  }

  function handleCardClick(event: MouseEvent<HTMLElement>) {
    const target = event.target instanceof Element ? event.target : null;
    if (busy || target?.closest("button, a")) return;
    if (message && complete) {
      setDigits(Array(CODE_LENGTH).fill(""));
      setMessage("");
      focusDigit(0);
      return;
    }
    if (target?.closest("input")) return;
    const emptyIndex = digits.findIndex((digit) => !digit);
    focusDigit(emptyIndex === -1 ? 0 : emptyIndex);
  }

  function closeRobotInfo() {
    setRobotInfoOpen(false);
    robotInfoTrigger.current?.focus({ preventScroll: true });
  }

  function handleHelpKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && robotInfoOpen) {
      event.preventDefault();
      closeRobotInfo();
    }
  }

  useEffect(() => {
    if (robotInfoOpen && document.activeElement === robotInfoTrigger.current) {
      robotInfoPanel.current?.focus({ preventScroll: true });
    }
  }, [robotInfoOpen]);

  useLayoutEffect(() => {
    if (pendingFocus.current !== null) {
      focusDigit(pendingFocus.current);
      pendingFocus.current = null;
    }
  }, [digits]);

  useEffect(() => {
    // Re-entering or pasting the same code can retry a failed request.
    if (complete) formRef.current?.requestSubmit();
  }, [digits, complete]);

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
    if (submitting.current || !complete) return;
    submitting.current = true;
    setPhase("verifying");
    setMessage("");
    try {
      const response = await fetch("/api/admin/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message || "登录失败，请稍后重试");
      } else {
        setPhase("redirecting");
        window.location.replace(nextPath);
        return;
      }
    } catch {
      setMessage("连接失败，请检查网络后重试");
    }
    submitting.current = false;
    setPhase("idle");
  }

  return <main className={styles.loginPage}>
    <div className={styles.loginShell} onKeyDown={handleHelpKeyDown}>
    <header className={styles.loginHeader}>
      <Link href="/" className={styles.siteName} aria-label="返回 offplan 首页">
        <span className={styles.siteWordmark}>offplan</span>
        <span className={styles.siteDot} aria-hidden="true" />
      </Link>
      <span className={styles.portalBadge}>管理后台登录</span>
    </header>
    <div className={styles.cardGroup}>
    <section className={styles.card} aria-labelledby="login-title" onClick={handleCardClick}>
      <figure className={styles.robotGuide}>
        <figcaption className={styles.guideCopy}>
          <h1 id="login-title">请输入验证码</h1>
          <ol className={styles.steps}>
            <li><span className={styles.stepNumber}>1 .</span><span>通过企微扫一扫</span></li>
            <li><span className={styles.stepNumber}>2 .</span><span>给企微机器人洛洛发送 <strong>“验证码”</strong></span></li>
          </ol>
          <button ref={robotInfoTrigger} className={styles.whyButton} type="button"
            aria-expanded={robotInfoOpen} aria-controls="robot-explanation"
            onClick={() => setRobotInfoOpen((open) => !open)}>
            为何使用企微机器人？
          </button>
        </figcaption>
        <div className={styles.qrCode}>
          {qrFailed ? <div className={styles.qrError}>
            <p role="status">二维码加载失败</p>
            <button type="button" onClick={() => {
              setQrRetry(Date.now());
              setQrFailed(false);
            }}>重新加载</button>
          </div> : <Image className={styles.qrImage}
            src={qrRetry ? `/images/wecom-robot-qr.png?retry=${qrRetry}` : qrSrc}
            width={176} height={176} alt="洛洛企微机器人二维码" loading="eager" unoptimized
            onError={() => setQrFailed(true)} />}
        </div>
      </figure>
      <form ref={formRef} className={styles.form} onSubmit={login} aria-busy={busy}>
        <fieldset className={styles.codeGroup} disabled={busy}>
          <legend className={styles.srOnly}>6 位数字验证码</legend>
          {digits.map((digit, index) => (
            <input key={index} ref={(element) => { inputs.current[index] = element; }}
              className={styles.digit} name={`code-${index + 1}`} type="text" inputMode="numeric"
              autoComplete={index === 0 ? "one-time-code" : "off"} pattern="[0-9]" maxLength={CODE_LENGTH}
              required value={digit} aria-label={`验证码第 ${index + 1} 位`} aria-invalid={Boolean(message)}
              aria-describedby={message ? "login-error" : "login-status"}
              onFocus={(event) => event.currentTarget.select()}
              onClick={(event) => event.currentTarget.select()}
              onChange={(event) => fillDigits(index, event.target.value)}
              onPaste={(event) => pasteCode(event, index)}
              onKeyDown={(event) => handleKeyDown(event, index)} />
          ))}
        </fieldset>
        <div className={styles.feedback}>
          {busy ? <p id="login-status" className={styles.status} role="status">
            {phase === "redirecting" ? "登录成功，正在进入…" : "正在验证…"}
          </p>
            : message ? <p id="login-error" className={styles.error} role="alert">{message}</p>
              : <p id="login-status" className={styles.status}>请输入 6 位验证码</p>}
        </div>
      </form>
    </section>
    {robotInfoOpen ? <aside ref={robotInfoPanel} id="robot-explanation" className={styles.explanationCard}
      aria-labelledby="robot-explanation-title" tabIndex={-1}>
      <div className={styles.explanationHeader}>
        <h2 id="robot-explanation-title">
          为何使用<span className={styles.robotLabel}>
            <Image src={iconSrc} width={20} height={20} alt="" loading="eager" unoptimized className={styles.explanationIcon} />
            企微机器人</span>？
        </h2>
        <button className={styles.closeExplanation} type="button" aria-label="关闭说明" onClick={closeRobotInfo}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <ul className={styles.explanationList}>
        <li>
          <h3>保护内部信息</h3>
          <p>后台涉及排班与人员信息，需要登录后查看，减少内部信息直接暴露在公网的风险。</p>
        </li>
        <li>
          <h3>复用企微身份核验</h3>
          <p>借助企微已有的组织身份与机器人访问限制，减少单独注册账号、维护名单和核验身份的成本。</p>
        </li>
        <li>
          <h3>仅组织成员可取码</h3>
          <p>只有机器人所在企微组织的成员才能领取验证码。请使用对应组织的企微账号联系机器人。</p>
        </li>
      </ul>
    </aside> : null}
    </div>
    </div>
  </main>;
}
