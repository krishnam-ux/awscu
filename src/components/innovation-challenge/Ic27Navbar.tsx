'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';

const NAV_ITEMS = [
  { label: 'About', href: '/innovation-challenge-2027#about' },
  { label: 'Themes', href: '/innovation-challenge-2027#themes' },
  { label: 'Rounds', href: '/innovation-challenge-2027#rounds' },
  { label: 'Rules', href: '/innovation-challenge-2027#eligibility' },
  { label: 'FAQ', href: '/innovation-challenge-2027#faq' },
];

export default function Ic27Navbar({ registrationPage = false }: { registrationPage?: boolean }) {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={`fixed top-0 inset-x-0 z-50 transition-colors duration-300 ${
        scrolled || registrationPage || open
          ? 'bg-[#0A0A0C]/95 backdrop-blur-md border-b border-[#F2EEE6]/14'
          : 'bg-transparent border-b border-[#F2EEE6]/10'
      }`}
    >
      <div className="max-w-[1440px] mx-auto px-5 sm:px-8 lg:px-12 h-[72px] flex items-center justify-between gap-4">
        {/* Original HACKNOVA 2027 geometric monogram & wordmark */}
        <Link
          href="/innovation-challenge-2027"
          aria-label="HACKNOVA 2027 Home"
          className="flex items-center gap-3 group shrink-0 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#E8491D]"
        >
          <svg
            viewBox="0 0 36 36"
            className="h-7 w-7 sm:h-8 sm:w-8 shrink-0 overflow-visible"
            fill="none"
            aria-hidden="true"
          >
            <path d="M6 6.5 L12.5 5 L12.5 31 L6 29.5 Z" fill="#F2EEE6" />
            <path d="M23.5 5 L30 6.5 L30 29.5 L23.5 31 Z" fill="#F2EEE6" />
            <path d="M3 22.8 L33 13.2 L33 16.4 L3 26 Z" fill="#E8491D" />
            <path
              d="M18 11.2 L19.45 16.55 L24.8 18 L19.45 19.45 L18 24.8 L16.55 19.45 L11.2 18 L16.55 16.55 Z"
              fill="#F2EEE6"
              className="transition-transform duration-300 origin-center group-hover:scale-110"
            />
          </svg>

          <span className="flex items-center gap-2.5 leading-none">
            <span className="hn-display font-bold uppercase text-[#F2EEE6] text-[15px] sm:text-[17px] tracking-[0.14em]">
              HACKNOVA
            </span>
            <span className="h-3.5 w-[1px] bg-[#E8491D]" aria-hidden="true" />
            <span className="hn-mono font-medium text-[11px] sm:text-[12px] tracking-[0.18em] text-[#E8491D]">
              2027
            </span>
          </span>
        </Link>

        {/* Desktop Nav */}
        <nav className="hidden lg:flex items-center gap-8" aria-label="Primary">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.label}
              href={item.href}
              className="hn-mono text-[11px] uppercase tracking-[0.16em] text-[#F2EEE6]/75 hover:text-[#F2EEE6] transition-colors relative py-1 after:content-[''] after:absolute after:bottom-0 after:left-0 after:w-0 after:h-[1px] after:bg-[#E8491D] hover:after:w-full after:transition-all after:duration-200"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        {/* Right CTA */}
        <div className="hidden lg:flex items-center gap-5">
          <Link
            href="/innovation-challenge-2027/register#ppt-submission"
            className="hn-mono text-[11px] uppercase tracking-[0.14em] text-[#F2EEE6]/70 hover:text-[#E8491D] transition-colors"
          >
            Submit PPT
          </Link>
          <Link
            href="/innovation-challenge-2027/register"
            className="hn-btn-primary !py-2.5 !px-5 !text-[11px]"
          >
            <span>Register</span>
            <span aria-hidden="true">&rarr;</span>
          </Link>
        </div>

        {/* Mobile menu trigger */}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label="Toggle navigation menu"
          aria-expanded={open}
          className="lg:hidden h-10 w-10 flex items-center justify-center border border-[#F2EEE6]/25 text-[#F2EEE6] hover:border-[#E8491D] transition-colors"
        >
          {open ? (
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
              <path strokeLinecap="square" d="M6 18L18 6M6 6l12 12" />
            </svg>
          ) : (
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
              <path strokeLinecap="square" d="M4 8h16M4 16h16" />
            </svg>
          )}
        </button>
      </div>

      {/* Mobile Drawer */}
      {open && (
        <>
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setOpen(false)}
            className="lg:hidden fixed inset-x-0 top-[72px] bottom-0 bg-black/75 z-40"
          />
          <div className="lg:hidden relative z-50 border-b border-[#E8491D]/60 bg-[#0A0A0C] px-5 py-6 space-y-1 shadow-[0_24px_48px_rgba(0,0,0,0.85)]">
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.label}
                href={item.href}
                onClick={() => setOpen(false)}
                className="block py-3 hn-display text-lg font-medium text-[#F2EEE6] border-b border-[#F2EEE6]/10 hover:text-[#E8491D] transition-colors"
              >
                {item.label}
              </Link>
            ))}
            <div className="pt-5 grid grid-cols-1 gap-3">
              <Link
                href="/innovation-challenge-2027/register"
                onClick={() => setOpen(false)}
                className="hn-btn-primary w-full"
              >
                Register Your Team &rarr;
              </Link>
              <Link
                href="/innovation-challenge-2027/register#ppt-submission"
                onClick={() => setOpen(false)}
                className="hn-btn-outline-dark w-full"
              >
                Submit Round 01 PPT
              </Link>
            </div>
          </div>
        </>
      )}
    </header>
  );
}
