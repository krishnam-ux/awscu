'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import Ic27Navbar from './Ic27Navbar';
import {
  IC27_ABOUT_COPY,
  IC27_AWS_BUILD_SECTION,
  IC27_CHALLENGE_THEMES,
  IC27_DEFAULT_SCHEDULE_PHASES,
  IC27_ELIGIBILITY_RULES,
  IC27_EVALUATION_CRITERIA,
  IC27_EVENT_META,
  IC27_FAQS,
  IC27_HOW_IT_WORKS,
  IC27_SUBMISSION_GUIDELINES,
  IC27_SUGGESTED_AWS_SERVICES,
  IC27_TWO_ROUND_STRUCTURE,
  IC27_WHY_PARTICIPATE,
} from '@/lib/innovationChallengeConfig';
import type { SchedulePhase, WinnerAnnouncement } from '@/types/innovationChallenge';

const TICKER_ITEMS = [
  'HACKNOVA 2027',
  'INNOVATE. BUILD. PRESENT. INSPIRE.',
  'TEAMS OF 2–3 · CROSS-COLLEGE ALLOWED',
  '06 FINAL THEMES',
  'FEE ₹200 / TEAM · USE BUILD50 → ₹150',
  'ROUND 01 — INITIAL EVALUATION',
  'ROUND 02 — GOOGLE MEET FINALS',
  'REWARDS ≈ ₹28,000',
];

export default function Ic27LandingClient() {
  const [activeThemeIndex, setActiveThemeIndex] = useState(0);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [schedulePhases, setSchedulePhases] = useState<SchedulePhase[]>(IC27_DEFAULT_SCHEDULE_PHASES);
  const [registrationOpen, setRegistrationOpen] = useState<boolean>(true);
  const [pptMaxFileSizeMb, setPptMaxFileSizeMb] = useState<number>(IC27_EVENT_META.defaultPptMaxFileSizeMb);
  const [round2DateLabel, setRound2DateLabel] = useState<string>('To be announced');
  const [round2DurationLabel, setRound2DurationLabel] = useState<string>('To be announced');
  const [round2DetailsLabel, setRound2DetailsLabel] = useState<string>(
    'Only teams shortlisted from Round 01 advance to the Final Round to present their proposed solution live on Google Meet.'
  );
  const [resultsPublished, setResultsPublished] = useState<boolean>(false);
  const [winners, setWinners] = useState<WinnerAnnouncement[]>([]);
  const [rewardsSummary, setRewardsSummary] = useState<string>(IC27_EVENT_META.prizeHeadline);
  const [heroScrollY, setHeroScrollY] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/innovation-challenge-2027/public-status', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (typeof data.registrationOpen === 'boolean') setRegistrationOpen(data.registrationOpen);
        if (typeof data.pptMaxFileSizeMb === 'number' && data.pptMaxFileSizeMb >= 1) {
          setPptMaxFileSizeMb(data.pptMaxFileSizeMb);
        }
        if (typeof data.round2DateLabel === 'string' && data.round2DateLabel.trim()) {
          setRound2DateLabel(data.round2DateLabel);
        }
        if (typeof data.round2DurationLabel === 'string' && data.round2DurationLabel.trim()) {
          setRound2DurationLabel(data.round2DurationLabel);
        }
        if (typeof data.round2DetailsLabel === 'string' && data.round2DetailsLabel.trim()) {
          setRound2DetailsLabel(data.round2DetailsLabel);
        }
        if (typeof data.resultsPublished === 'boolean') {
          setResultsPublished(data.resultsPublished);
        }
        if (Array.isArray(data.winners)) {
          setWinners(data.winners);
        }
        if (typeof data.rewardsSummary === 'string' && data.rewardsSummary.trim()) {
          setRewardsSummary(data.rewardsSummary);
        }
        if (Array.isArray(data.schedulePhases) && data.schedulePhases.length > 0) {
          setSchedulePhases(data.schedulePhases);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Natural scroll parallax for hero visual only
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        setHeroScrollY(Math.min(window.scrollY, 700));
        rafId = 0;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Crisp scroll reveals — also reveals elements already passed on anchor jumps / fast scroll
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const els = Array.from(root.querySelectorAll('.hn-reveal'));

    const revealPassedOrVisible = () => {
      const cutoff = window.innerHeight + 80;
      for (const el of els) {
        if (el.classList.contains('is-visible')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top < cutoff) {
          el.classList.add('is-visible');
        }
      }
    };

    revealPassedOrVisible();

    if (typeof IntersectionObserver === 'undefined') {
      els.forEach((el) => el.classList.add('is-visible'));
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting || entry.boundingClientRect.top < window.innerHeight) {
            entry.target.classList.add('is-visible');
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.01, rootMargin: '0px 0px 80px 0px' }
    );
    els.forEach((el) => io.observe(el));

    window.addEventListener('scroll', revealPassedOrVisible, { passive: true });
    window.addEventListener('resize', revealPassedOrVisible, { passive: true });
    window.addEventListener('hashchange', revealPassedOrVisible);
    const rafSweep = window.requestAnimationFrame(revealPassedOrVisible);
    const lateSweep = window.setTimeout(revealPassedOrVisible, 250);
    return () => {
      io.disconnect();
      window.removeEventListener('scroll', revealPassedOrVisible);
      window.removeEventListener('resize', revealPassedOrVisible);
      window.removeEventListener('hashchange', revealPassedOrVisible);
      window.cancelAnimationFrame(rafSweep);
      window.clearTimeout(lateSweep);
    };
  }, [schedulePhases]);

  const activeTheme = IC27_CHALLENGE_THEMES[activeThemeIndex] || IC27_CHALLENGE_THEMES[0];

  return (
    <div ref={rootRef} className="relative bg-[#0A0A0C] text-[#F2EEE6]">
      <div className="hn-grain fixed inset-0 z-40 pointer-events-none" aria-hidden="true" />
      <Ic27Navbar />

      {/* ================================================================= */}
      {/* 00. EDITORIAL POSTER HERO (OBSIDIAN INK)                           */}
      {/* ================================================================= */}
      <section
        id="home"
        className="relative min-h-[100svh] flex flex-col justify-between pt-[76px] bg-[#0A0A0C] hn-ink-grid overflow-hidden"
      >
        <div className="max-w-[1440px] mx-auto w-full px-5 sm:px-8 lg:px-12 flex-1 flex flex-col justify-center py-4 lg:py-6">
          {/* Top overline ledger */}
          <div className="hn-enter flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-4 pb-3.5 border-b border-[#F2EEE6]/14 hn-mono text-[10px] sm:text-[11px] uppercase tracking-[0.16em] text-[#9C978D]">
            <span>AWS Student Builder Group &middot; CU&#8209;UP, Lucknow Campus</span>
            <span className="text-[#E8491D]">{IC27_EVENT_META.tagline}</span>
          </div>

          {/* Monumental Display Wordmark Headline */}
          <div className="hn-enter hn-enter-d1 py-3 sm:py-4 lg:py-4 border-b border-[#F2EEE6]/14">
            <h1 className="hn-display font-bold uppercase text-[#F2EEE6] tracking-[-0.045em] leading-[0.88] text-[clamp(2.5rem,7.2vw,6.4rem)]">
              HACK<span className="text-[#E8491D]">NOVA</span>
              <span className="block sm:inline-block sm:ml-6 mt-1 sm:mt-0 font-normal text-[#F2EEE6]/35 tracking-[-0.03em] text-[clamp(1.85rem,4.4vw,3.9rem)] align-baseline">
                2027
              </span>
            </h1>
          </div>

          {/* Asymmetric Split: Copy left, Large Editorial Photo right */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 py-4 lg:py-5 items-center">
            <div className="hn-enter hn-enter-d2 lg:col-span-5 flex flex-col justify-between gap-6">
              <p className="text-base sm:text-lg lg:text-[1.2rem] text-[#F2EEE6]/90 leading-[1.5] font-normal max-w-[44ch]">
                {IC27_EVENT_META.description}
              </p>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                {registrationOpen ? (
                  <Link href="/innovation-challenge-2027/register" className="hn-btn-primary">
                    <span>Register Your Team</span>
                    <span aria-hidden="true">&rarr;</span>
                  </Link>
                ) : (
                  <span className="hn-btn-outline-dark opacity-60 cursor-not-allowed">
                    Registration Closed
                  </span>
                )}
                <a href="#themes" className="hn-btn-outline-dark">
                  Explore Themes
                </a>
              </div>
            </div>

            <div className="hn-enter hn-enter-d3 lg:col-span-7">
              <div
                className="hn-photo aspect-[16/9] lg:max-h-[340px] w-full border border-[#F2EEE6]/16"
                style={{ transform: `translate3d(0, ${heroScrollY * -0.03}px, 0)` }}
              >
                <img
                  src="/images/ic27/students-brainstorming.jpg"
                  alt="College students collaborating around laptops and sketches during HACKNOVA 2027"
                  loading="eager"
                  className="h-full w-full object-cover object-center"
                />
                <div
                  className="pointer-events-none absolute inset-0"
                  style={{
                    background:
                      'linear-gradient(180deg, rgba(10,10,12,0) 58%, rgba(10,10,12,0.78) 100%)',
                  }}
                />
                <div className="hidden sm:flex absolute bottom-3.5 left-5 right-5 items-center justify-between hn-mono text-[10px] uppercase tracking-[0.18em] text-[#F2EEE6]/85">
                  <span>[ FIG. 01 ] Online Collaboration</span>
                  <span>Round 01 PPT &rarr; Round 02 Final</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Architectural Fact Strip */}
        <div className="border-t border-[#F2EEE6]/14 bg-[#0D0D10]">
          <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 grid grid-cols-2 md:grid-cols-5 divide-x divide-[#F2EEE6]/10">
            {[
              { k: 'Duration', v: '48 Hours (2 Days)' },
              { k: 'Format', v: 'Online Hackathon' },
              { k: 'Team Size', v: '2–3 Members' },
              { k: 'Standard Fee', v: '₹200 / Team', accent: true },
              { k: 'Coupon BUILD50', v: '−₹50 → ₹150 / Team', accent: true },
            ].map((fact, idx) => (
              <div
                key={fact.k}
                className={`py-4 px-3 sm:px-5 ${idx === 4 ? 'col-span-2 md:col-span-1 border-t md:border-t-0 border-[#F2EEE6]/10' : ''} ${idx === 2 || idx === 3 ? 'border-t md:border-t-0 border-[#F2EEE6]/10' : ''}`}
              >
                <div className="hn-mono text-[10px] uppercase tracking-[0.18em] text-[#9C978D]">
                  {fact.k}
                </div>
                <div
                  className={`hn-display text-sm sm:text-base font-semibold mt-1 ${
                    fact.accent ? 'text-[#E8491D]' : 'text-[#F2EEE6]'
                  }`}
                >
                  {fact.v}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* SIGNAL VERMILION MARQUEE BAND                                      */}
      {/* ================================================================= */}
      <div className="bg-[#E8491D] text-[#0A0A0C] py-3 overflow-hidden" aria-hidden="true">
        <div className="hn-marquee-track items-center gap-12">
          {[...TICKER_ITEMS, ...TICKER_ITEMS].map((item, idx) => (
            <span
              key={`${item}-${idx}`}
              className="hn-mono text-[11px] font-semibold uppercase tracking-[0.2em] whitespace-nowrap inline-flex items-center gap-12"
            >
              <span>{item}</span>
              <span className="h-1.5 w-1.5 bg-[#0A0A0C] rotate-45" />
            </span>
          ))}
        </div>
      </div>

      {/* ================================================================= */}
      {/* [ 01 ] ABOUT MANIFESTO (WARM ARCHITECTURAL BONE)                   */}
      {/* ================================================================= */}
      <section id="about" className="bg-[#F2EEE6] text-[#0A0A0C] py-24 lg:py-32">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12">
          <div className="hn-reveal grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 pb-16 border-b border-[#0A0A0C]/14">
            <div className="lg:col-span-4">
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D] font-medium">
                [ 01 ] About the Hackathon
              </div>
              <p className="hn-mono text-xs text-[#5C574F] mt-4 leading-relaxed max-w-[32ch]">
                Organized by {IC27_EVENT_META.organizer}.
              </p>
            </div>

            <div className="lg:col-span-8 space-y-6">
              <h2 className="hn-display font-semibold text-3xl sm:text-4xl lg:text-5xl tracking-[-0.03em] leading-[1.05] text-[#0A0A0C] max-w-[20ch]">
                {IC27_ABOUT_COPY.title}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-4 text-[15px] sm:text-base text-[#36332E] leading-[1.72]">
                {IC27_ABOUT_COPY.paragraphs.map((p, idx) => (
                  <p key={idx}>{p}</p>
                ))}
              </div>
            </div>
          </div>

          {/* Editorial Photo Diptych */}
          <div className="hn-reveal grid grid-cols-1 lg:grid-cols-12 gap-6 pt-12">
            <figure className="lg:col-span-7 space-y-3">
              <div className="hn-photo aspect-[16/10] bg-[#141418]">
                <img
                  src="/images/ic27/devs-coding-together.jpg"
                  alt="Three developers reviewing code and architecture together at an engineering desk"
                  loading="lazy"
                  className="h-full w-full object-cover object-center"
                />
              </div>
              <figcaption className="flex justify-between items-center hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">
                <span>01 / Collaborative Architecture</span>
                <span>Teams of 2–3</span>
              </figcaption>
            </figure>

            <figure className="lg:col-span-5 space-y-3 flex flex-col justify-between">
              <div className="hn-photo aspect-[16/10] lg:aspect-[4/3] bg-[#141418]">
                <img
                  src="/images/ic27/late-night-build.jpg"
                  alt="Close-up of developer hands typing on a matte-black mechanical keyboard in warm amber light"
                  loading="lazy"
                  className="h-full w-full object-cover object-center"
                />
              </div>
              <figcaption className="flex justify-between items-center hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">
                <span>02 / Focused Execution</span>
                <span>48 Hours</span>
              </figcaption>
            </figure>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ 02 ] THE SIX FINAL CHALLENGE THEMES (OBSIDIAN INTERACTIVE INDEX) */}
      {/* ================================================================= */}
      <section id="themes" className="bg-[#0A0A0C] text-[#F2EEE6] py-24 lg:py-32 border-b border-[#F2EEE6]/12">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12">
          <div className="hn-reveal flex flex-col md:flex-row md:items-end justify-between gap-6 pb-12 border-b border-[#F2EEE6]/14">
            <div>
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D]">
                [ 02 ] Challenge Themes
              </div>
              <h2 className="hn-display font-semibold text-3xl sm:text-4xl lg:text-6xl tracking-[-0.035em] leading-[1.0] mt-4">
                Six tracks. One focus.
              </h2>
            </div>
            <p className="text-sm sm:text-base text-[#9C978D] max-w-[38ch] leading-relaxed">
              Every team selects exactly one final theme during registration. Explore each domain below.
            </p>
          </div>

          {/* Desktop Interactive Ledger + Sticky Artwork Showcase */}
          <div className="hidden lg:grid lg:grid-cols-12 gap-12 pt-4 items-start">
            <div className="lg:col-span-6 divide-y divide-[#F2EEE6]/12 border-b border-[#F2EEE6]/12">
              {IC27_CHALLENGE_THEMES.map((theme, idx) => {
                const active = idx === activeThemeIndex;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onMouseEnter={() => setActiveThemeIndex(idx)}
                    onFocus={() => setActiveThemeIndex(idx)}
                    onClick={() => setActiveThemeIndex(idx)}
                    className={`w-full text-left py-7 flex items-start gap-6 group transition-colors cursor-pointer ${
                      active ? 'text-[#F2EEE6]' : 'text-[#F2EEE6]/60 hover:text-[#F2EEE6]'
                    }`}
                  >
                    <span
                      className={`hn-mono text-xs pt-1.5 transition-colors ${
                        active ? 'text-[#E8491D]' : 'text-[#9C978D]'
                      }`}
                    >
                      {theme.code}
                    </span>
                    <div className="flex-1 min-w-0">
                      <h3 className="hn-display font-semibold text-2xl tracking-[-0.02em] leading-tight">
                        {theme.name}
                      </h3>
                      <p className="text-sm text-[#9C978D] mt-2 leading-relaxed">
                        {theme.description}
                      </p>
                    </div>
                    <span
                      aria-hidden="true"
                      className={`hn-mono text-sm pt-1.5 transition-transform duration-200 ${
                        active ? 'text-[#E8491D] translate-x-1' : 'text-[#9C978D]/50'
                      }`}
                    >
                      &rarr;
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="lg:col-span-6 lg:sticky lg:top-24 pt-6">
              <div className="border border-[#F2EEE6]/14 bg-[#111115] overflow-hidden">
                <div className="hn-photo aspect-[16/10] bg-[#141418]">
                  <img
                    key={activeTheme.id}
                    src={activeTheme.imagePath}
                    alt={activeTheme.imageAlt}
                    className="h-full w-full object-cover object-center hn-step-in"
                  />
                </div>
                <div className="p-7 space-y-5">
                  <div className="flex items-center justify-between hn-mono text-[11px] uppercase tracking-[0.18em]">
                    <span className="text-[#E8491D]">Track {activeTheme.code} / 06</span>
                    <span className="text-[#9C978D]">{activeTheme.shortTitle}</span>
                  </div>
                  <h3 className="hn-display font-semibold text-2xl text-[#F2EEE6] tracking-[-0.02em]">
                    {activeTheme.name}
                  </h3>
                  <p className="text-sm text-[#B8B3AA] leading-relaxed">
                    {activeTheme.description}
                  </p>
                  <div className="flex flex-wrap gap-x-5 gap-y-2 pt-4 border-t border-[#F2EEE6]/12 hn-mono text-[11px] uppercase tracking-[0.12em] text-[#9C978D]">
                    {activeTheme.focusAreas.map((area) => (
                      <span key={area} className="inline-flex items-center gap-2">
                        <span className="h-1 w-1 bg-[#E8491D]" />
                        {area}
                      </span>
                    ))}
                  </div>
                  <div className="pt-2">
                    <Link
                      href={`/innovation-challenge-2027/register?theme=${activeTheme.id}`}
                      className="hn-btn-primary w-full"
                    >
                      <span>Select {activeTheme.shortTitle}</span>
                      <span aria-hidden="true">&rarr;</span>
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Mobile & Tablet Stacked Theme Visual Chapters */}
          <div className="lg:hidden grid grid-cols-1 md:grid-cols-2 gap-8 pt-10">
            {IC27_CHALLENGE_THEMES.map((theme) => (
              <article key={theme.id} className="border-b border-[#F2EEE6]/14 pb-8 flex flex-col justify-between gap-5">
                <div>
                  <div className="hn-photo aspect-[16/10] bg-[#141418] mb-5">
                    <img
                      src={theme.imagePath}
                      alt={theme.imageAlt}
                      loading="lazy"
                      className="h-full w-full object-cover object-center"
                    />
                  </div>
                  <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-[#E8491D]">
                    Track {theme.code}
                  </div>
                  <h3 className="hn-display font-semibold text-xl sm:text-2xl text-[#F2EEE6] mt-2 leading-tight">
                    {theme.name}
                  </h3>
                  <p className="text-sm text-[#9C978D] mt-2 leading-relaxed">
                    {theme.description}
                  </p>
                </div>
                <Link
                  href={`/innovation-challenge-2027/register?theme=${theme.id}`}
                  className="hn-mono text-[11px] uppercase tracking-[0.16em] text-[#F2EEE6] hover:text-[#E8491D] inline-flex items-center gap-2 self-start"
                >
                  <span>Register with theme</span>
                  <span aria-hidden="true">&rarr;</span>
                </Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ 03 ] TWO-ROUND COMPETITION STRUCTURE (WARM BONE BROADSHEET)      */}
      {/* ================================================================= */}
      <section id="rounds" className="bg-[#F2EEE6] text-[#0A0A0C] py-24 lg:py-32">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12">
          <div className="hn-reveal max-w-3xl pb-14 border-b border-[#0A0A0C]/14">
            <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D] font-medium">
              [ 03 ] Two-Round Format
            </div>
            <h2 className="hn-display font-semibold text-3xl sm:text-4xl lg:text-6xl tracking-[-0.035em] leading-[1.02] mt-4">
              Submit your blueprint. Earn the final stage.
            </h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#0A0A0C]/14 border-b border-[#0A0A0C]/14">
            {IC27_TWO_ROUND_STRUCTURE.map((round, idx) => {
              const isRound1 = idx === 0;
              return (
                <div
                  key={round.id}
                  className={`hn-reveal py-12 lg:py-16 ${isRound1 ? 'lg:pr-14' : 'lg:pl-14'} flex flex-col justify-between gap-10`}
                >
                  <div className="space-y-6">
                    <div className="flex items-center justify-between hn-mono text-[11px] uppercase tracking-[0.18em]">
                      <span className="text-[#E8491D] font-medium">{round.label}</span>
                      <span className="text-[#5C574F]">{round.subtitle}</span>
                    </div>

                    <div className="flex items-baseline gap-5">
                      <span className="hn-display text-6xl sm:text-7xl font-normal tracking-[-0.04em] text-[#0A0A0C]/18 leading-none select-none">
                        {round.roundNumber}
                      </span>
                      <h3 className="hn-display font-semibold text-3xl sm:text-4xl tracking-[-0.025em] leading-tight">
                        {round.title}
                      </h3>
                    </div>

                    <p className="text-[15px] sm:text-base text-[#36332E] leading-[1.7] max-w-[54ch]">
                      {isRound1 ? round.description : round2DetailsLabel}
                    </p>

                    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 pt-4 border-t border-[#0A0A0C]/12 text-sm text-[#1E1C19]">
                      {round.requirements.map((req) => (
                        <li key={req} className="flex items-start gap-2.5">
                          <span className="h-1.5 w-1.5 bg-[#E8491D] mt-2 shrink-0" />
                          <span>{req}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-6 border-t border-[#0A0A0C]/12">
                    <div className="hn-mono text-[11px] uppercase tracking-[0.12em] text-[#5C574F] space-y-1">
                      <div>
                        {isRound1
                          ? `${round.formatsLabel} (Max ${pptMaxFileSizeMb}\u00A0MB)`
                          : round.formatsLabel}
                      </div>
                      {!isRound1 && (
                        <div>Date: {round2DateLabel} · Duration: {round2DurationLabel}</div>
                      )}
                    </div>

                    {isRound1 ? (
                      <Link
                        href="/innovation-challenge-2027/register#ppt-submission"
                        className="hn-btn-primary shrink-0"
                      >
                        <span>Submit PPT</span>
                        <span aria-hidden="true">&rarr;</span>
                      </Link>
                    ) : (
                      <span className="hn-mono text-[10px] uppercase tracking-[0.18em] text-[#0A0A0C] border border-[#0A0A0C]/30 px-3.5 py-2 self-start sm:self-center">
                        Shortlist Only
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ 04 ] SCHEDULE & WORKFLOW (CHARCOAL INK LEDGER)                   */}
      {/* ================================================================= */}
      <section id="schedule" className="bg-[#111115] text-[#F2EEE6] py-24 lg:py-28 border-b border-[#F2EEE6]/12">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12">
          <div className="hn-reveal flex flex-col md:flex-row md:items-end justify-between gap-6 pb-10 border-b border-[#F2EEE6]/14">
            <div>
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D]">
                [ 04 ] Challenge Workflow
              </div>
              <h2 className="hn-display font-semibold text-3xl sm:text-4xl lg:text-5xl tracking-[-0.03em] mt-3">
                Sequence of milestones
              </h2>
            </div>
            <span className="hn-mono text-[11px] uppercase tracking-[0.16em] text-[#9C978D]">
              Official timings published by organizers
            </span>
          </div>

          <div className="divide-y divide-[#F2EEE6]/12">
            {schedulePhases.map((phase) => (
              <div
                key={phase.id}
                className="hn-reveal py-7 grid grid-cols-1 md:grid-cols-12 gap-4 items-baseline hover:bg-[#F2EEE6]/[0.02] transition-colors px-1"
              >
                <span className="md:col-span-1 hn-mono text-sm text-[#E8491D]">
                  {phase.stepNumber}
                </span>
                <div className="md:col-span-4">
                  <h3 className="hn-display text-xl font-semibold text-[#F2EEE6]">
                    {phase.title}
                  </h3>
                  <span className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#9C978D]">
                    {phase.subtitle}
                  </span>
                </div>
                <p className="md:col-span-5 text-sm text-[#B8B3AA] leading-relaxed">
                  {phase.description}
                </p>
                <span className="md:col-span-2 md:text-right hn-mono text-[11px] uppercase tracking-[0.12em] text-[#9C978D]">
                  {phase.timingLabel}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ 05 ] WHY PARTICIPATE & HOW IT WORKS (OBSIDIAN INK)               */}
      {/* ================================================================= */}
      <section className="bg-[#0A0A0C] text-[#F2EEE6] py-24 lg:py-32 border-b border-[#F2EEE6]/12">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 grid grid-cols-1 lg:grid-cols-12 gap-16">
          <div className="lg:col-span-6 space-y-10">
            <div className="hn-reveal">
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D]">
                [ 05 ] Why Participate
              </div>
              <h2 className="hn-display font-semibold text-3xl sm:text-4xl tracking-[-0.03em] mt-3">
                Designed for substance over noise.
              </h2>
            </div>

            <div className="divide-y divide-[#F2EEE6]/12 border-t border-b border-[#F2EEE6]/12">
              {IC27_WHY_PARTICIPATE.map((item) => (
                <div key={item.index} className="hn-reveal py-6 grid grid-cols-12 gap-4">
                  <span className="col-span-2 hn-mono text-xs text-[#E8491D] pt-1">{item.index}</span>
                  <div className="col-span-10">
                    <h3 className="hn-display font-semibold text-lg text-[#F2EEE6]">{item.title}</h3>
                    <p className="text-sm text-[#9C978D] mt-1.5 leading-relaxed">{item.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-6 space-y-10">
            <div className="hn-reveal">
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D]">
                [ 06 ] How It Works
              </div>
              <h2 className="hn-display font-semibold text-3xl sm:text-4xl tracking-[-0.03em] mt-3">
                Four steps from idea to panel.
              </h2>
            </div>

            <div className="divide-y divide-[#F2EEE6]/12 border-t border-b border-[#F2EEE6]/12">
              {IC27_HOW_IT_WORKS.map((item) => (
                <div key={item.step} className="hn-reveal py-6 grid grid-cols-12 gap-4">
                  <span className="col-span-2 hn-mono text-xs text-[#F2EEE6]/50 pt-1">
                    {item.step} /
                  </span>
                  <div className="col-span-10">
                    <h3 className="hn-display font-semibold text-lg text-[#F2EEE6]">{item.title}</h3>
                    <p className="text-sm text-[#9C978D] mt-1.5 leading-relaxed">{item.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ 07 ] ELIGIBILITY, RULES & SUBMISSION GUIDELINES (WARM BONE)      */}
      {/* ================================================================= */}
      <section id="eligibility" className="bg-[#F2EEE6] text-[#0A0A0C] py-24 lg:py-32">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 space-y-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
            <div className="lg:col-span-5 hn-reveal space-y-8">
              <div>
                <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D] font-medium">
                  [ 07 ] Eligibility &amp; Rules
                </div>
                <h2 className="hn-display font-semibold text-3xl sm:text-4xl lg:text-5xl tracking-[-0.03em] mt-3 leading-[1.04]">
                  Clear rules for every squad.
                </h2>
              </div>

              <div className="border-t-2 border-[#0A0A0C] pt-5 space-y-2">
                <div className="hn-mono text-[10px] uppercase tracking-[0.18em] text-[#5C574F]">
                  Registration Fee (Per Team)
                </div>
                <div className="hn-display font-bold text-4xl tracking-[-0.03em] text-[#0A0A0C]">
                  ₹200 <span className="text-base font-normal text-[#5C574F]">/ team</span>
                </div>
                <div className="inline-flex items-center gap-2 border border-[#E8491D] bg-[#E8491D]/10 px-3 py-1.5 hn-mono text-xs text-[#0A0A0C]">
                  <span>Coupon <strong className="text-[#E8491D]">BUILD50</strong></span>
                  <span>&middot;</span>
                  <span>₹50 off &rarr; <strong>₹150 / team</strong></span>
                </div>
                <p className="text-xs text-[#5C574F] pt-1">
                  Applies once per team whether you register 2 or 3 members. Never charged per participant.
                </p>
              </div>
            </div>

            <div className="lg:col-span-7 hn-reveal divide-y divide-[#0A0A0C]/14 border-t border-b border-[#0A0A0C]/14">
              {IC27_ELIGIBILITY_RULES.map((rule, idx) => (
                <div key={idx} className="py-4 flex items-baseline gap-5">
                  <span className="hn-mono text-xs text-[#E8491D] shrink-0">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <p className="text-[15px] text-[#1E1C19] leading-relaxed">{rule}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Submission Guidelines + Studio Photo */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-center pt-12 border-t border-[#0A0A0C]/14">
            <figure className="lg:col-span-6 hn-reveal space-y-3">
              <div className="hn-photo aspect-[16/10] bg-[#141418]">
                <img
                  src="/images/ic27/team-presentation.jpg"
                  alt="Team of students reviewing and presenting their solution prototype on a studio monitor"
                  loading="lazy"
                  className="h-full w-full object-cover object-center"
                />
              </div>
              <figcaption className="flex justify-between hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">
                <span>03 / Presentation Readiness</span>
                <span>PPT · PPTX · PDF</span>
              </figcaption>
            </figure>

            <div className="lg:col-span-6 hn-reveal space-y-7">
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D] font-medium">
                Submission Guidelines
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-8">
                {IC27_SUBMISSION_GUIDELINES.map((item) => (
                  <div key={item.title} className="space-y-2 border-t border-[#0A0A0C]/20 pt-4">
                    <h3 className="hn-display font-semibold text-base text-[#0A0A0C]">{item.title}</h3>
                    <p className="text-sm text-[#4A463F] leading-relaxed">{item.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ BUILD WITH AWS ] PARTICIPANT PROJECT REQUIREMENT (OBSIDIAN)      */}
      {/* ================================================================= */}
      <section id="build-with-aws" className="bg-[#111115] text-[#F2EEE6] py-24 lg:py-28 border-t border-b border-[#F2EEE6]/12">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 space-y-14">
          <div className="hn-reveal grid grid-cols-1 lg:grid-cols-12 gap-10 pb-12 border-b border-[#F2EEE6]/14">
            <div className="lg:col-span-5 space-y-4">
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D]">
                Mandatory Project Requirement
              </div>
              <h2 className="hn-display font-bold uppercase text-3xl sm:text-4xl lg:text-5xl tracking-[-0.03em] leading-[1.0]">
                {IC27_AWS_BUILD_SECTION.title}
              </h2>
              <p className="hn-mono text-[11px] uppercase tracking-[0.14em] text-[#9C978D] pt-1">
                Minimum 1 Genuine AWS Service Per Project
              </p>
            </div>
            <div className="lg:col-span-7 space-y-4 text-[15px] sm:text-base text-[#D4D0C8] leading-[1.72]">
              {IC27_AWS_BUILD_SECTION.paragraphs.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
              <p className="text-sm text-[#E8491D] font-medium pt-1">
                Note: Simply mentioning AWS in a presentation or README without real integration does not qualify.
              </p>
            </div>
          </div>

          <div className="hn-reveal space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <h3 className="hn-display font-semibold text-xl sm:text-2xl text-[#F2EEE6]">
                Suggested AWS Services Reference
              </h3>
              <span className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#9C978D]">
                Examples only — any legitimate AWS service qualifies
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border-t border-l border-[#F2EEE6]/12">
              {IC27_SUGGESTED_AWS_SERVICES.map((svc) => (
                <div
                  key={svc.name}
                  className="p-5 border-r border-b border-[#F2EEE6]/12 bg-[#0A0A0C]/60 hover:bg-[#0A0A0C] transition-colors space-y-1.5"
                >
                  <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#E8491D]">
                    {svc.category}
                  </div>
                  <div className="hn-display font-semibold text-base text-[#F2EEE6]">
                    {svc.name}
                  </div>
                  <p className="text-xs text-[#9C978D] leading-relaxed">{svc.description}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="hn-reveal border-l-2 border-[#E8491D] bg-[#0A0A0C] p-6 sm:p-8 space-y-4">
            <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-[#E8491D]">
              Cost &amp; Security Guidance
            </div>
            <ul className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3 text-sm text-[#D4D0C8] leading-relaxed">
              {IC27_AWS_BUILD_SECTION.costAndSecurityNotes.map((note, idx) => (
                <li key={idx} className="flex items-start gap-2.5">
                  <span className="h-1.5 w-1.5 bg-[#E8491D] mt-2 shrink-0" />
                  <span>{note}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ 08 ] EVALUATION DIMENSIONS (OBSIDIAN — NO INVENTED PERCENTAGES)  */}
      {/* ================================================================= */}
      <section className="bg-[#0A0A0C] text-[#F2EEE6] py-24 lg:py-28">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12">
          <div className="hn-reveal flex flex-col md:flex-row md:items-end justify-between gap-6 pb-10 border-b border-[#F2EEE6]/14">
            <div>
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D]">
                [ 08 ] Judging Criteria
              </div>
              <h2 className="hn-display font-semibold text-3xl sm:text-4xl lg:text-5xl tracking-[-0.03em] mt-3">
                Weighted 100% evaluation rubric
              </h2>
            </div>
            <span className="hn-mono text-[11px] uppercase tracking-[0.14em] text-[#9C978D]">
              Total = 100% Weighted Score
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-[#F2EEE6]/12 border-b border-[#F2EEE6]/12">
            {IC27_EVALUATION_CRITERIA.map((c, idx) => (
              <div key={c.label} className="hn-reveal py-8 md:px-6 first:md:pl-0 last:md:pr-0 space-y-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="hn-mono text-xs text-[#9C978D]">0{idx + 1}</span>
                  <span className="hn-display font-bold text-2xl text-[#E8491D]">{c.weight}</span>
                </div>
                <h3 className="hn-display font-semibold text-lg text-[#F2EEE6] leading-snug">
                  {c.label}
                </h3>
                <p className="text-sm text-[#9C978D] leading-relaxed">{c.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ 09 ] REWARDS & PUBLISHED WINNERS (SIGNAL VERMILION)              */}
      {/* ================================================================= */}
      <section className="bg-[#E8491D] text-[#0A0A0C] py-20 lg:py-24">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 space-y-10">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="hn-reveal">
              <div className="hn-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-[#0A0A0C]/70 mb-3">
                [ 09 ] Rewards &amp; Certificates
              </div>
              <h2 className="hn-display font-bold uppercase text-3xl sm:text-5xl lg:text-6xl tracking-[-0.035em] leading-[0.98]">
                {rewardsSummary}
              </h2>
            </div>
            <p className="hn-reveal hn-mono text-xs sm:text-sm uppercase tracking-[0.12em] text-[#0A0A0C] font-medium border-t lg:border-t-0 lg:border-l border-[#0A0A0C]/30 pt-4 lg:pt-0 lg:pl-8 max-w-[38ch]">
              {IC27_EVENT_META.prizeSubline}
            </p>
          </div>

          {resultsPublished && winners.length > 0 && (
            <div className="border-t border-[#0A0A0C]/30 pt-8 grid grid-cols-1 md:grid-cols-3 gap-5">
              {winners.map((w) => (
                <div key={w.registrationId} className="bg-[#0A0A0C] text-[#F2EEE6] p-6 space-y-2">
                  <div className="hn-mono text-[10px] uppercase tracking-[0.18em] text-[#E8491D]">
                    {w.label} &middot; #{w.rank}
                  </div>
                  <div className="hn-display font-bold text-2xl">{w.teamName}</div>
                  <div className="text-xs text-[#B8B3AA]">{w.themeName}</div>
                  {w.finalScore !== null && (
                    <div className="hn-mono text-xs text-emerald-400 pt-2">Score: {w.finalScore}/100</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ================================================================= */}
      {/* [ 10 ] FAQ ACCORDION (WARM ARCHITECTURAL BONE)                     */}
      {/* ================================================================= */}
      <section id="faq" className="bg-[#F2EEE6] text-[#0A0A0C] py-24 lg:py-32">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 grid grid-cols-1 lg:grid-cols-12 gap-12">
          <div className="lg:col-span-4 hn-reveal">
            <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D] font-medium">
              [ 10 ] FAQ
            </div>
            <h2 className="hn-display font-semibold text-3xl sm:text-4xl tracking-[-0.03em] mt-3">
              Questions, answered directly.
            </h2>
            <p className="text-sm text-[#5C574F] mt-4 leading-relaxed max-w-[34ch]">
              Everything you need to know about team sizes, the six themes, Round 01 PPT submission, and OTP verification.
            </p>
          </div>

          <div className="lg:col-span-8 hn-reveal divide-y divide-[#0A0A0C]/14 border-t border-b border-[#0A0A0C]/14">
            {IC27_FAQS.map((faq, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={idx}>
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    aria-expanded={isOpen}
                    className="w-full py-5 flex items-center justify-between gap-6 text-left group cursor-pointer"
                  >
                    <span
                      className={`hn-display font-semibold text-base sm:text-lg transition-colors ${
                        isOpen ? 'text-[#E8491D]' : 'text-[#0A0A0C] group-hover:text-[#E8491D]'
                      }`}
                    >
                      {faq.question}
                    </span>
                    <span className="hn-mono text-lg text-[#E8491D] shrink-0">
                      {isOpen ? '−' : '+'}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="pb-6 pr-8 text-sm sm:text-[15px] text-[#3E3B35] leading-relaxed">
                      {faq.answer}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* CLOSING CTA & EDITORIAL FOOTER (OBSIDIAN INK)                      */}
      {/* ================================================================= */}
      <section className="bg-[#0A0A0C] text-[#F2EEE6] py-24 lg:py-32 border-b border-[#F2EEE6]/12">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12">
          <div className="hn-reveal flex flex-col lg:flex-row lg:items-end justify-between gap-10">
            <div>
              <div className="hn-mono text-[11px] uppercase tracking-[0.2em] text-[#E8491D] mb-4">
                Registration Open
              </div>
              <h2 className="hn-display font-bold uppercase text-4xl sm:text-6xl lg:text-7xl tracking-[-0.04em] leading-[0.94]">
                Build what matters.
                <br />
                <span className="text-[#F2EEE6]/40">Start your squad.</span>
              </h2>
            </div>

            <div className="flex flex-col sm:flex-row gap-3.5 shrink-0">
              {registrationOpen ? (
                <Link href="/innovation-challenge-2027/register" className="hn-btn-primary">
                  <span>Register Your Team</span>
                  <span aria-hidden="true">&rarr;</span>
                </Link>
              ) : (
                <span className="hn-btn-outline-dark opacity-60 cursor-not-allowed">
                  Registration Closed
                </span>
              )}
              <Link
                href="/innovation-challenge-2027/register#ppt-submission"
                className="hn-btn-outline-dark"
              >
                Submit Round 01 PPT
              </Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="bg-[#070709] text-[#9C978D] py-10 px-5 sm:px-8 lg:px-12">
        <div className="max-w-[1440px] mx-auto flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-1">
            <div className="hn-display font-bold uppercase text-sm tracking-[0.14em] text-[#F2EEE6]">
              HACKNOVA <span className="text-[#E8491D]">2027</span>
            </div>
            <div className="text-xs">
              Presented by {IC27_EVENT_META.organizer}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 hn-mono text-[11px] uppercase tracking-[0.14em]">
            <a href="#about" className="hover:text-[#F2EEE6] transition-colors">About</a>
            <a href="#themes" className="hover:text-[#F2EEE6] transition-colors">Themes</a>
            <a href="#rounds" className="hover:text-[#F2EEE6] transition-colors">Rounds</a>
            <a href="#eligibility" className="hover:text-[#F2EEE6] transition-colors">Rules</a>
            <a href="#faq" className="hover:text-[#F2EEE6] transition-colors">FAQ</a>
            <Link href="/" className="text-[#E8491D] hover:text-[#F2EEE6] transition-colors">
              Main Website &rarr;
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
