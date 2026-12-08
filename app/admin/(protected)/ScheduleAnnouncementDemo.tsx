"use client";

import { useState } from "react";
import styles from "./ScheduleAnnouncementDemo.module.css";

const weekName = "12月14日–20日排班";
const riderName = "林小雨";
const slots = [
  { label: "午高峰", time: "11:00–14:00" },
  { label: "晚高峰", time: "17:00–20:00" },
];
const days = [
  { date: 14, weekday: "周一", remaining: 2 },
  { date: 15, weekday: "周二", remaining: 0 },
  { date: 16, weekday: "周三", remaining: 1 },
  { date: 17, weekday: "周四", remaining: 2 },
  { date: 18, weekday: "周五", remaining: 1 },
  { date: 19, weekday: "周六", remaining: 0 },
  { date: 20, weekday: "周日", remaining: 1 },
];

export default function ScheduleAnnouncementDemo() {
  const [step, setStep] = useState<"weeks" | "roster" | "rider">("weeks");
  const [slot, setSlot] = useState("");
  const [restDay, setRestDay] = useState<number | null>(null);
  const [scheduled, setScheduled] = useState(false);

  function reset() {
    setStep("weeks");
    setSlot("");
    setRestDay(null);
    setScheduled(false);
  }

  return (
    <section className={styles.demo} aria-labelledby="schedule-demo-title">
      <div className={styles.caption}>
        <h3 id="schedule-demo-title">手机界面演示 <small>示例数据</small></h3>
        {step !== "weeks" && <button type="button" onClick={reset}>重新体验</button>}
      </div>
      <div className={styles.screen}>
        <div className={styles.screenHeader}>
          {step !== "weeks" && (
            <button type="button" onClick={() => setStep(step === "rider" ? "roster" : "weeks")}>
              {step === "rider" ? "‹ 名单" : "‹ 排班周"}
            </button>
          )}
          <strong>{step === "weeks" ? "排班周" : weekName}</strong>
        </div>

        <div className={styles.screenBody}>
          {step === "weeks" && (
            <button type="button" className={styles.week} onClick={() => setStep("roster")}>
              {weekName} <span aria-hidden="true">›</span>
            </button>
          )}

          {step === "roster" && (
            <>
              {scheduled && <div className={styles.notice} role="status">演示排班已保存，{riderName}已移到「已排班」。</div>}
              {[false, true].map((group) => (
                <div key={String(group)} className={styles.group}>
                  <strong>{group ? "已排班" : "未排班"} <small>{scheduled === group ? 1 : 0} 人</small></strong>
                  {scheduled === group ? (
                    <div className={styles.team}>
                      <span>向阳小队</span>
                      <button type="button" onClick={() => setStep("rider")}>{riderName}</button>
                    </div>
                  ) : <span className={styles.empty}>暂无骑手</span>}
                </div>
              ))}
            </>
          )}

          {step === "rider" && (
            <div className={styles.sheet}>
              <strong className={styles.riderName}>{riderName}</strong>
              <div className={styles.sectionLabel}>统一出勤时段 <small>{slot ? 1 : 0}/1</small></div>
              <div className={styles.slots}>
                {slots.map(({ label, time }) => (
                  <button key={label} type="button" disabled={scheduled} aria-pressed={slot === label}
                    onClick={() => setSlot(slot === label ? "" : label)}>
                    <strong>{label}</strong>
                    <small>{time}</small>
                  </button>
                ))}
              </div>
              <div className={styles.sectionLabel}>{scheduled ? "排休日期" : "指定排休日期"}{!scheduled && <small>可选</small>}</div>
              <div className={styles.days}>
                {days.map(({ date, weekday, remaining }) => {
                  const selected = restDay === date;
                  const quota = remaining - (scheduled && selected ? 1 : 0);
                  return (
                    <button key={date} type="button" disabled={scheduled || quota === 0} aria-pressed={selected}
                      onClick={() => setRestDay(selected ? null : date)}>
                      <small>{weekday}</small>
                      <strong>12-{date}</strong>
                      {scheduled && selected && <small>排休</small>}
                      <small>{quota ? `剩余 ${quota}` : "已满"}</small>
                    </button>
                  );
                })}
              </div>
              {!scheduled && <button className={styles.save} type="button" disabled={!slot} onClick={() => {
                setScheduled(true);
                setStep("roster");
              }}>模拟保存</button>}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
