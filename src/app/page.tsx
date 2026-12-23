import Link from 'next/link';
import { siteConfig } from '@/data/siteConfig';
import { db } from '@/lib/db';
import { formatDisplayDate } from '@/lib/eventDateUtils';
import HeroSlider from '@/components/HeroSlider';

export const dynamic = 'force-dynamic';

// Reusable registration status badge renderer
const renderRegStatusBadge = (status: string | undefined) => {
  const s = (status || 'Not Open').toUpperCase();
  let styleClasses = 'bg-slate-50 text-slate-500 border-slate-200';
  
  if (s === 'OPEN') {
    styleClasses = 'bg-emerald-50 text-emerald-700 border-emerald-200';
  } else if (s === 'FULL') {
    styleClasses = 'bg-red-50 text-red-700 border-red-200';
  } else if (s === 'NOT OPEN') {
    styleClasses = 'bg-amber-50 text-amber-700 border-amber-200';
  } else if (s === 'CLOSED') {
    styleClasses = 'bg-slate-100 text-slate-650 border-slate-350';
  }

  return (
    <span className={`inline-flex px-2 py-0.5 rounded text-[8px] font-bold font-sans uppercase tracking-wider border ${styleClasses}`}>
      REGISTRATION {s}
    </span>
  );
};

// Reusable custom initials avatar component
function InitialsAvatar({ name }: { name: string }) {
  const initials = name
    .split(' ')
    .map((n) => n.replace(/[^A-Za-z]/g, ''))
    .filter((n) => n.length > 0)
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="h-10 w-10 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center font-display font-extrabold text-xs text-brand-navy flex-shrink-0">
      {initials}
    </div>
  );
}

export default async function Home() {
  const events = await db.events.getAll();
  const registrations = await db.eventRegistrations.getAll();

  const upcomingEvents = events
    .filter(event => {
      const s = (event.status || '').toUpperCase();
      return s === 'UPCOMING' || s === 'PLANNED';
    })
    .map(event => {
      const count = registrations.filter(r => r.eventId === event.id && r.status !== 'Rejected' && r.status !== 'Cancelled').length;
      return {
        ...event,
        registrationCount: count
      };
    });

  const exploreTechnologies = [
    { title: 'AWS Cloud', desc: 'Core cloud infrastructure, virtualization foundations, VPC networks, and serverless compute paradigms.' },
    { title: 'AI & Machine Learning', desc: 'Exploring prediction pipelines, modeling, dataset training steps, and SageMaker toolsets.' },
    { title: 'Data & Analytics', desc: 'Data lakes, warehouse scaling, stream event processing, and reporting frameworks.' },
    { title: 'DevOps', desc: 'Continuous deployment pipelines, automated tests, and Infrastructure as Code workflows.' },
    { title: 'Cybersecurity', desc: 'Identity access security rules, encryption, security group filters, and audit logs.' },
    { title: 'Generative AI', desc: 'Understanding Foundation Models, token configurations, and building search agents.' }
  ];

  const aboutPrinciples = [
    { label: 'Learn', desc: 'Study cloud architectures, artificial intelligence, and developer methodologies.' },
    { label: 'Build', desc: 'Deploy cloud repositories, script automations, and launch software products.' },
    { label: 'Collaborate', desc: 'Coordinate peer study cohorts and review codebase designs.' },
    { label: 'Participate', desc: 'Engage in workshops, discussion panels, and group reviews.' },
    { label: 'Share', desc: 'Contribute technical notes, write docs, and showcase projects.' },
    { label: 'Explore', desc: 'Track release schedules, evaluate cloud metrics, and learn new frameworks.' }
  ];

  return (
    <div className="flex flex-col w-full bg-white text-slate-900 font-sans">
      {/* 1. HERO SLIDER SECTION */}
      <HeroSlider />

      {/* 1B. FEATURED HACKATHON — HACKNOVA 2027 (High-visibility placement) */}
      <section className="relative bg-[#0A0A0C] text-[#F2EEE6] border-b border-[#E8491D]/40 overflow-hidden">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-8 space-y-4">
              <div className="flex flex-wrap items-center gap-2.5 text-[10px] font-mono uppercase tracking-[0.18em]">
                <span className="inline-flex items-center px-2.5 py-1 bg-[#E8491D] text-[#0A0A0C] font-bold">
                  Featured Hackathon
                </span>
                <span className="text-[#F2EEE6]/70">
                  48 Hours · Online · Teams of 2–3 · Build With AWS
                </span>
              </div>

              <h2 className="font-display font-extrabold text-3xl sm:text-4xl lg:text-5xl tracking-tight leading-[1.02]">
                HACK<span className="text-[#E8491D]">NOVA</span>{' '}
                <span className="font-normal text-[#F2EEE6]/70">2027</span>
              </h2>

              <p className="text-xs sm:text-sm text-[#D4D0C8] leading-relaxed max-w-2xl">
                Innovate. Build. Present. Inspire. Collaborate with college students for 48 hours to build real-world solutions powered by AWS services — Round 01 PPT &amp; prototype submission leading to Round 02 live jury finals on Google Meet.
              </p>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] font-mono text-[#F2EEE6]/80 pt-1">
                <span>Fee: <strong className="text-white">₹200 / team</strong></span>
                <span className="text-[#E8491D]">Coupon BUILD50 → ₹150 / team</span>
                <span>Rewards ≈ <strong className="text-white">₹28,000</strong></span>
              </div>
            </div>

            <div className="lg:col-span-4 flex flex-col sm:flex-row lg:flex-col gap-3">
              <Link
                href="/innovation-challenge-2027/register"
                className="inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#E8491D] hover:bg-[#d13f17] text-white font-display font-bold text-xs sm:text-sm uppercase tracking-wider transition-colors"
              >
                <span>Register Your Team</span>
                <span aria-hidden="true">&rarr;</span>
              </Link>
              <Link
                href="/innovation-challenge-2027"
                className="inline-flex items-center justify-center gap-2 px-5 py-3 border border-[#F2EEE6]/30 hover:border-[#E8491D] text-[#F2EEE6] font-display font-semibold text-xs sm:text-sm uppercase tracking-wider transition-colors"
              >
                <span>Explore HACKNOVA 2027</span>
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 2. COMMUNITY SNAPSHOT (Light Gray Background, py-8 spacing, dividers) */}
      <section className="bg-[#F5F7FA] border-b border-border-gray py-8">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 text-xs font-sans text-slate-500 divide-y md:divide-y-0 lg:divide-x divide-slate-200">
            <div className="flex items-center">
              <span className="font-display font-bold text-slate-900 text-sm md:text-base tracking-tight">
                AWS Student Builder Group
              </span>
            </div>
            <div className="pt-4 md:pt-0 lg:pl-6 space-y-1">
              <span className="text-[9px] uppercase font-bold tracking-wider text-slate-400 font-display">UNIVERSITY</span>
              <p className="font-bold text-slate-800 text-xs">Chandigarh University – Uttar Pradesh</p>
            </div>
            <div className="pt-4 md:pt-0 lg:pl-6 space-y-1">
              <span className="text-[9px] uppercase font-bold tracking-wider text-slate-400 font-display">LEADERSHIP</span>
              <p className="font-bold text-slate-800 text-xs">{siteConfig.leader.name}</p>
            </div>
            <div className="pt-4 md:pt-0 lg:pl-6 space-y-1">
              <span className="text-[9px] uppercase font-bold tracking-wider text-slate-400 font-display">FOCUS</span>
              <p className="font-bold text-slate-800 text-xs">Cloud &bull; AI &bull; Data &bull; DevOps</p>
            </div>
          </div>
        </div>
      </section>

      {/* 3. DARK CLOUD SECTION (Deep Navy background `#0B1B2B`) */}
      <section className="py-16 sm:py-20 bg-brand-navy border-b border-navy-dark text-white">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
          <div className="space-y-2">
            <span className="text-[10px] uppercase font-bold tracking-widest text-aws-orange font-display">WHAT WE EXPLORE</span>
            <h2 className="font-display font-extrabold text-2xl sm:text-3xl text-white tracking-tight leading-tight">
              Cloud, AI & Emerging Technology
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {exploreTechnologies.map((tech, idx) => (
              <div
                key={idx}
                className="group p-6 bg-navy-dark border border-slate-800 rounded-md flex flex-col justify-between h-full transition-all duration-200 hover:border-aws-orange hover:-translate-y-1 hover:shadow-lg hover:shadow-black/30"
              >
                <div className="space-y-4">
                  {/* Clean Technical monochrome icon accent */}
                  <div className="h-6 w-6 text-aws-orange mb-2 transition-transform duration-200 group-hover:scale-110">
                    <svg fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                    </svg>
                  </div>
                  <h4 className="font-display font-bold text-white text-sm">{tech.title}</h4>
                  <p className="text-xs text-slate-400 font-sans leading-relaxed">{tech.desc}</p>
                </div>
                <div className="pt-6 flex items-center text-[10px] font-bold text-aws-orange transition-colors">
                  <span>Explore Parameters</span>
                  <span className="inline-block transition-transform duration-200 group-hover:translate-x-1.5 ml-1">&rarr;</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 4. ABOUT SECTION (Split Editorial Layout with bullet list) */}
      <section className="py-16 sm:py-20 bg-white border-b border-border-gray">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
          {/* Left Column */}
          <div className="lg:col-span-5 space-y-2">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-display block">ABOUT THE COMMUNITY</span>
            <h3 className="font-display font-extrabold text-2xl sm:text-3xl text-brand-navy tracking-tight">
              Learn. Build. Collaborate.
            </h3>
          </div>
          
          {/* Right Column */}
          <div className="lg:col-span-7 space-y-8">
            <p className="text-xs sm:text-sm text-slate-600 font-sans leading-relaxed">
              AWS Student Builder Group at Chandigarh University – Uttar Pradesh is a student-led technology community focused on learning, experimentation, collaboration and project building across cloud computing, artificial intelligence, data, DevOps and emerging technologies.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4">
              {aboutPrinciples.map((item, idx) => (
                <div key={idx} className="space-y-1 font-sans text-xs">
                  <div className="flex items-center space-x-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-aws-orange"></span>
                    <strong className="text-slate-800">{item.label}</strong>
                  </div>
                  <p className="text-slate-500 pl-3 leading-relaxed">{item.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 5. VERIFICATION SECTION */}
      <section className="py-16 sm:py-20 bg-[#F5F7FA] border-b border-border-gray">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="max-w-2xl">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-display">VERIFICATION</span>
            <h2 className="font-display font-extrabold text-2xl text-brand-navy tracking-tight leading-tight mt-1">
              Community Verification
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* AWS Builder Center */}
            <div className="tech-card-new rounded-md p-6 flex flex-col justify-between h-full border-t-[3px] border-t-aws-orange bg-white">
              <div className="space-y-4">
                <span className="inline-flex px-2 py-0.5 rounded text-[9px] font-bold font-sans uppercase tracking-wider bg-slate-100 border border-slate-200 text-slate-650">
                  PUBLIC LISTING
                </span>
                <h4 className="font-display font-bold text-slate-900 text-sm">AWS BUILDER CENTER</h4>
                <p className="text-xs text-slate-500 font-sans leading-relaxed">
                  AWS Student Builder Group listing status.
                </p>
              </div>
              <div className="pt-6">
                {siteConfig.AWS_BUILDER_CENTER_URL ? (
                  <a href={siteConfig.AWS_BUILDER_CENTER_URL} target="_blank" rel="noopener noreferrer" className="btn-primary py-1.5 text-xs w-full text-center">
                    View Official Listing
                  </a>
                ) : (
                  <span className="text-[11px] font-semibold text-slate-400 font-sans">
                    Coming Soon
                  </span>
                )}
              </div>
            </div>

            {/* University Association */}
            <div className="tech-card-new rounded-md p-6 flex flex-col justify-between h-full border-t-[3px] border-t-brand-navy bg-white">
              <div className="space-y-4">
                <span className="inline-flex px-2 py-0.5 rounded text-[9px] font-bold font-sans uppercase tracking-wider bg-slate-100 border border-slate-200 text-slate-650">
                  UNIVERSITY ASSOCIATION
                </span>
                <h4 className="font-display font-bold text-slate-900 text-sm">UNIVERSITY ASSOCIATION</h4>
                <div className="text-xs text-slate-500 font-sans space-y-1">
                  <p className="font-bold text-slate-800">School of Computer Science and Engineering</p>
                  <p>Chandigarh University – Uttar Pradesh</p>
                </div>
              </div>
              <div className="pt-6">
                <Link href="/verification" className="text-xs text-brand-navy hover:text-aws-orange font-bold font-sans">
                  Learn Verification standing &rarr;
                </Link>
              </div>
            </div>

            {/* Community Contact */}
            <div className="tech-card-new rounded-md p-6 flex flex-col justify-between h-full border-t-[3px] border-t-aws-blue bg-white">
              <div className="space-y-4">
                <span className="inline-flex px-2 py-0.5 rounded text-[9px] font-bold font-sans uppercase tracking-wider bg-slate-100 border border-slate-200 text-slate-650">
                  COMMUNITY CONTACT
                </span>
                <h4 className="font-display font-bold text-slate-900 text-sm">COMMUNITY LEADERSHIP</h4>
                <div className="text-xs text-slate-500 font-sans space-y-1">
                  <p className="font-bold text-slate-800">Abhay Shukla</p>
                  <p>AWS Student Builder Group Leader</p>
                </div>
              </div>
              <div className="pt-6">
                <a href="mailto:shuklaabhayas0@gmail.com" className="text-xs text-brand-navy hover:text-aws-orange font-bold font-sans">
                  Get in Touch &rarr;
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 6. LEADERSHIP (Initials Avatars) */}
      <section className="py-16 sm:py-20 bg-white border-b border-border-gray">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
          <div className="max-w-2xl">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-display">COORDINATORS</span>
            <h2 className="font-display font-extrabold text-2xl text-brand-navy tracking-tight leading-tight mt-1">
              Community Leadership
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {/* Abhay Shukla */}
            <div className="tech-card-new rounded-md p-6 flex items-start space-x-4 bg-white">
              <InitialsAvatar name={siteConfig.leader.name} />
              <div className="space-y-2 font-sans text-xs">
                <h4 className="font-bold text-slate-900 text-sm font-display">{siteConfig.leader.name}</h4>
                <p className="font-bold text-slate-500 uppercase tracking-wider text-[9px]">{siteConfig.leader.role}</p>
                <p className="text-slate-600 leading-relaxed">{siteConfig.leader.description}</p>
              </div>
            </div>
          </div>
        </div>
      </section>
      {/* 7. EVENTS Section */}
      <section className="py-16 sm:py-20 bg-[#F5F7FA] border-b border-border-gray">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          {upcomingEvents.length > 0 ? (
            <>
              <div className="max-w-2xl">
                <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-display">CALENDAR</span>
                <h2 className="font-display font-extrabold text-2xl text-brand-navy tracking-tight leading-tight mt-1">
                  UPCOMING EVENTS
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {upcomingEvents.map((event, idx) => (
                  <div
                    key={idx}
                    className="group relative rounded-lg p-6 bg-white border border-slate-200 shadow-sm flex flex-col justify-between h-full hover:border-aws-orange hover:-translate-y-1 hover:shadow-md transition-all duration-200 font-sans"
                  >
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap gap-1.5">
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[8px] font-bold font-sans uppercase tracking-wider bg-orange-50 border border-orange-200 text-aws-orange">
                            <span className="w-1.5 h-1.5 rounded-full bg-aws-orange mr-1 animate-pulse-subtle"></span>
                            {event.status || 'Upcoming'}
                          </span>
                          {renderRegStatusBadge(event.registrationStatus)}
                        </div>
                        {event.number && (
                          <span className="text-[10px] font-mono text-slate-400 font-bold">{event.number}</span>
                        )}
                      </div>

                      <div className="space-y-1">
                        <span className="text-[10px] font-bold text-slate-505 uppercase tracking-widest block font-display">
                          {formatDisplayDate(event.date, event.month)}
                        </span>
                        <h3 className="font-display font-bold text-base text-slate-900 leading-snug group-hover:text-brand-navy transition-colors">
                          {event.title}
                        </h3>
                        {event.venue && (
                          <span className="text-[10px] text-slate-500 font-sans block mt-1">
                            📍 Venue: {event.venue}
                          </span>
                        )}
                      </div>

                      <div className="h-[1px] w-full bg-slate-100"></div>

                      <div className="space-y-2 text-xs font-sans">
                        <p className="text-slate-650 leading-relaxed">
                          {event.overview || event.focus}
                        </p>
                      </div>
                    </div>

                    <div className="mt-6 pt-4 border-t border-slate-100 flex gap-3 text-xs">
                      <Link
                        href="/events"
                        className="flex-grow text-center py-2 font-semibold rounded border border-slate-200 text-slate-700 bg-white hover:bg-slate-50 transition-colors cursor-pointer font-sans"
                      >
                        View Details
                      </Link>
                      {(() => {
                        const isCapacityFull = event.maxRegistrations && event.maxRegistrations > 0 && event.registrationCount && event.registrationCount >= event.maxRegistrations;
                        const regStatus = (event.registrationStatus || 'Not Open').toUpperCase();

                        if (regStatus === 'FULL' || isCapacityFull) {
                          return (
                            <span className="flex-grow text-center py-2 font-bold rounded border border-red-200 text-red-500 bg-red-50 font-sans text-xs">
                              Registration Full
                            </span>
                          );
                        }

                        if (regStatus === 'NOT OPEN') {
                          return (
                            <span className="flex-grow text-center py-2 font-semibold rounded border border-slate-200 text-slate-400 bg-slate-50 font-sans text-xs">
                              Registration Not Open
                            </span>
                          );
                        }

                        if (regStatus === 'CLOSED') {
                          return (
                            <span className="flex-grow text-center py-2 font-semibold rounded border border-slate-200 text-slate-400 bg-slate-50 font-sans text-xs">
                              Registration Closed
                            </span>
                          );
                        }

                        return (
                          <Link
                            href={`/events/${event.id}/register`}
                            className="flex-grow text-center py-2 font-bold rounded bg-aws-orange hover:bg-orange-600 text-white transition-colors cursor-pointer font-sans text-xs flex items-center justify-center"
                          >
                            Register for Event
                          </Link>
                        );
                      })()}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="max-w-2xl">
                <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-display">CALENDAR</span>
                <h2 className="font-display font-extrabold text-2xl text-brand-navy tracking-tight leading-tight mt-1">
                  NO UPCOMING EVENTS
                </h2>
              </div>

              <div className="tech-card-new rounded-md p-8 sm:p-12 text-center bg-white border border-border-gray max-w-xl mx-auto">
                <h4 className="font-display font-bold text-slate-900 text-sm mb-2">No upcoming events have been published yet</h4>
                <p className="text-xs text-slate-505 max-w-sm mx-auto leading-relaxed">
                  We are working to complete academic clearances for our local study workshops. Please check back later.
                </p>
              </div>
            </>
          )}
        </div>
      </section>

      {/* 8. COLLABORATE */}
      <section className="py-16 sm:py-20 bg-white">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 text-center space-y-6">
          <span className="text-[10px] uppercase font-bold tracking-widest text-slate-400 font-display">PARTNERSHIP</span>
          <h2 className="font-display font-extrabold text-2xl sm:text-3xl text-brand-navy">
            COLLABORATE WITH THE COMMUNITY
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 max-w-2xl mx-auto leading-relaxed font-sans">
            We welcome opportunities to collaborate with educational organizations, technology communities, mentors, speakers and learning platforms on student-focused technical initiatives.
          </p>
          <div className="pt-4 flex justify-center gap-3">
            <a
              href="https://chat.whatsapp.com/HuEI5i4I8KkEya47yBKynD"
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary text-xs py-1.5 px-4"
            >
              Join the Community
            </a>
            <Link href="/collaborate" className="btn-secondary text-xs py-1.5 px-4">
              Start a Conversation
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

// Trigger Netlify Rebuild
