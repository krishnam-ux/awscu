import fs from 'fs';
import path from 'path';

export type HacknovaEmailAssetMode = 'hosted' | 'cid' | 'relative';

export interface HacknovaRegistrationEmailParams {
  teamName: string;
  registrationId: string;
  eventUrl: string;
  recipientEmail: string;
}

export interface HacknovaEmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  contentId: string;
}

const SITE_BASE_URL = 'https://www.awssbgcuup.tech';

export const HACKNOVA_EMAIL_ASSET_FILES = [
  { key: 'wordmark', filename: 'hacknova-wordmark.png', cid: 'hn-wordmark', contentType: 'image/png' },
  { key: 'mosaic', filename: 'aws-sbg-mosaic.png', cid: 'hn-sbg-mosaic', contentType: 'image/png' },
  { key: 'laptop', filename: 'hacknova-laptop.png', cid: 'hn-laptop', contentType: 'image/png' },
  { key: 'footer', filename: 'footer-lucknow.png', cid: 'hn-footer-lucknow', contentType: 'image/png' },
  { key: 'calendar', filename: 'icon-calendar.png', cid: 'hn-icon-calendar', contentType: 'image/png' },
  { key: 'team', filename: 'icon-team.png', cid: 'hn-icon-team', contentType: 'image/png' },
  { key: 'rupee', filename: 'icon-rupee.png', cid: 'hn-icon-rupee', contentType: 'image/png' },
  { key: 'bolt', filename: 'icon-bolt.png', cid: 'hn-icon-bolt', contentType: 'image/png' },
  { key: 'clipboard', filename: 'icon-clipboard.png', cid: 'hn-icon-clipboard', contentType: 'image/png' },
  { key: 'mail', filename: 'icon-mail-white.png', cid: 'hn-icon-mail', contentType: 'image/png' },
  { key: 'globe', filename: 'icon-globe-white.png', cid: 'hn-icon-globe', contentType: 'image/png' },
] as const;

type AssetKey = (typeof HACKNOVA_EMAIL_ASSET_FILES)[number]['key'] | 'cuLogo' | 'awsLogo';

function resolveAssetUrls(mode: HacknovaEmailAssetMode, localBaseDir?: string): Record<AssetKey, string> {
  // CU and AWS official logos are already hosted on production HTTPS
  const cuLogo = `${SITE_BASE_URL}/chandigarh-university-logo.jpg`;
  const awsLogo = `${SITE_BASE_URL}/aws-logo.png`;

  const map: Record<string, string> = { cuLogo, awsLogo };
  for (const item of HACKNOVA_EMAIL_ASSET_FILES) {
    if (mode === 'cid') {
      map[item.key] = `cid:${item.cid}`;
    } else if (mode === 'relative') {
      map[item.key] = localBaseDir ? `${localBaseDir}/${item.filename}` : `/images/email/${item.filename}`;
    } else {
      map[item.key] = `${SITE_BASE_URL}/images/email/${item.filename}`;
    }
  }
  return map as Record<AssetKey, string>;
}

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHref(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return `${SITE_BASE_URL}/innovation-challenge-2027`;
  if (/^https?:\/\//i.test(trimmed)) return escapeHtml(trimmed);
  return `${SITE_BASE_URL}/innovation-challenge-2027`;
}

/**
 * Generates the raw table-based, inline-CSS HTML template containing the exact
 * required placeholders: {{team_name}}, {{registration_id}}, {{event_url}}, {{recipient_email}}.
 */
export function buildHacknovaRegistrationEmailTemplate(
  assetMode: HacknovaEmailAssetMode = 'hosted',
  localBaseDir?: string
): string {
  const a = resolveAssetUrls(assetMode, localBaseDir);

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>HACKNOVA 2027 – Registration Confirmation</title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <style type="text/css">
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
    table { border-collapse: collapse !important; }
    body { margin: 0 !important; padding: 0 !important; width: 100% !important; background-color: #F3EEF9; }

    @media only screen and (max-width: 600px) {
      html, body { overflow-x: hidden !important; width: 100% !important; max-width: 100% !important; }
      .email-container { width: 100% !important; max-width: 100% !important; min-width: 0 !important; border-radius: 0 !important; }
      .outer-pad { padding: 0 !important; }
      .section-pad { padding-left: 16px !important; padding-right: 16px !important; box-sizing: border-box !important; }
      .wordmark-img { width: 100% !important; max-width: 300px !important; }
      .subtitle-text { font-size: 14px !important; }
      .logo-cell { display: block !important; width: 100% !important; text-align: center !important; border-right: 0 !important; padding: 7px 0 !important; box-sizing: border-box !important; }
      .logo-sep { display: none !important; }
      .stack-col { display: block !important; width: 100% !important; max-width: 100% !important; box-sizing: border-box !important; }
      .laptop-cell { padding: 18px 0 0 0 !important; text-align: center !important; }
      .laptop-img { width: 240px !important; max-width: 82% !important; margin: 0 auto !important; }
      .info-col, .info-col-3 { display: block !important; width: 100% !important; border-right: 0 !important; border-bottom: 1px solid #E5DAF3 !important; box-sizing: border-box !important; padding: 12px 14px !important; }
      .info-col-last { display: block !important; width: 100% !important; border-right: 0 !important; border-bottom: 0 !important; box-sizing: border-box !important; padding: 12px 14px !important; }
      .next-card-col { display: block !important; width: 100% !important; padding-right: 0 !important; padding-bottom: 14px !important; box-sizing: border-box !important; }
      .next-divider { display: none !important; }
      .next-list-col { display: block !important; width: 100% !important; padding-left: 0 !important; box-sizing: border-box !important; }
      .footer-link-cell { display: block !important; width: 100% !important; text-align: center !important; padding: 4px 0 !important; word-break: break-all !important; }
      .footer-pipe { display: none !important; }
      .cta-btn { padding: 13px 24px !important; font-size: 15px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#F3EEF9;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1A1530;">
  <!-- Hidden preheader for inbox preview -->
  <div style="display:none;font-size:1px;color:#F3EEF9;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">
    Registration confirmed for HACKNOVA 2027! Team {{team_name}} · Registration ID: {{registration_id}} · 48-Hour Online Innovation Challenge.
  </div>

  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F3EEF9;">
    <tr>
      <td align="center" class="outer-pad" style="padding:24px 12px;">
        <!-- Main Email Card (620px desktop) -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="email-container" style="width:100%;max-width:620px;background-color:#FFFFFF;border-radius:10px;overflow:hidden;border:1px solid #E8E0F4;box-shadow:0 8px 28px rgba(75,18,134,0.08);">

          <!-- Subtle top decorative accent bar -->
          <tr>
            <td style="height:4px;background-color:#6A22B0;font-size:0;line-height:0;">&nbsp;</td>
          </tr>

          <!-- 1. THREE-LOGO HEADER BAR -->
          <tr>
            <td class="section-pad" style="padding:20px 28px 14px 28px;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <!-- Left: Chandigarh University Uttar Pradesh -->
                  <td width="35%" align="center" valign="middle" class="logo-cell" style="padding:4px 10px 4px 0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                      <tr>
                        <td valign="middle" style="padding-right:5px;">
                          <img src="${a.cuLogo}" width="44" alt="Chandigarh University Logo" style="display:block;width:44px;height:auto;border:0;" />
                        </td>
                        <td valign="middle" align="left" style="font-family:Arial,Helvetica,sans-serif;line-height:1.08;">
                          <div style="font-size:11px;font-weight:900;color:#DC1F26;letter-spacing:0.2px;">CHANDIGARH</div>
                          <div style="font-size:12px;font-weight:900;color:#14122B;letter-spacing:0.2px;border-bottom:1.5px solid #DC1F26;padding-bottom:2px;margin-bottom:2px;">UNIVERSITY</div>
                          <div style="font-size:8.5px;font-weight:800;color:#DC1F26;letter-spacing:0.4px;">UTTAR PRADESH</div>
                        </td>
                      </tr>
                    </table>
                  </td>

                  <!-- Divider 1 -->
                  <td width="1" valign="middle" class="logo-sep" style="background-color:#23203A;font-size:0;line-height:0;width:1px;">&nbsp;</td>

                  <!-- Center: AWS Student Builder Group -->
                  <td width="40%" align="center" valign="middle" class="logo-cell" style="padding:4px 12px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                      <tr>
                        <td valign="middle" style="padding-right:9px;">
                          <img src="${a.mosaic}" width="40" height="40" alt="AWS Student Builder Group" style="display:block;width:40px;height:40px;border:0;" />
                        </td>
                        <td valign="middle" align="left" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.15;">
                          <div style="font-size:11px;font-weight:800;color:#14122B;">AWS Student</div>
                          <div style="font-size:11px;font-weight:800;color:#14122B;">Builder Group</div>
                          <div style="font-size:8.5px;font-weight:600;color:#2D2944;margin-top:2px;">Chandigarh University</div>
                          <div style="font-size:8.5px;font-weight:600;color:#2D2944;">Uttar Pradesh</div>
                        </td>
                      </tr>
                    </table>
                  </td>

                  <!-- Divider 2 -->
                  <td width="1" valign="middle" class="logo-sep" style="background-color:#23203A;font-size:0;line-height:0;width:1px;">&nbsp;</td>

                  <!-- Right: AWS Logo -->
                  <td width="24%" align="center" valign="middle" class="logo-cell" style="padding:4px 0 4px 10px;">
                    <img src="${a.awsLogo}" width="66" alt="AWS" style="display:block;width:66px;height:auto;margin:0 auto;border:0;" />
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 2. HERO HEADING: HACKNOVA 2027 -->
          <tr>
            <td align="center" class="section-pad" style="padding:12px 24px 6px 24px;background-color:#FFFFFF;">
              <img src="${a.wordmark}" width="380" alt="HACKNOVA" class="wordmark-img" style="display:block;width:100%;max-width:380px;height:auto;margin:0 auto;border:0;" />
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 24px 4px 24px;background-color:#FFFFFF;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                <tr>
                  <td valign="middle" style="padding-right:10px;">
                    <div style="width:52px;height:1.5px;background-color:#1A1530;font-size:0;line-height:0;">&nbsp;</div>
                  </td>
                  <td valign="middle" style="font-family:Arial,Helvetica,sans-serif;font-size:26px;font-weight:900;font-style:italic;color:#F57116;letter-spacing:3px;line-height:1;">
                    2027
                  </td>
                  <td valign="middle" style="padding-left:10px;">
                    <div style="width:52px;height:1.5px;background-color:#1A1530;font-size:0;line-height:0;">&nbsp;</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" class="subtitle-text" style="padding:4px 24px 22px 24px;background-color:#FFFFFF;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:16px;font-weight:600;color:#1C1833;letter-spacing:0.1px;">
              A 48-Hour Online Innovation Challenge
            </td>
          </tr>

          <!-- 3. REGISTRATION CONFIRMATION + LAPTOP ILLUSTRATION -->
          <tr>
            <td class="section-pad" style="padding:4px 28px 20px 28px;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <!-- Left Column: Confirmation Copy with purple left bar -->
                  <td width="59%" valign="middle" class="stack-col" style="padding:4px 14px 4px 16px;border-left:3.5px solid #7A28B8;">
                    <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:22px;font-weight:800;color:#14122B;line-height:1.25;margin:0 0 10px 0;">
                      Hello {{team_name}},
                    </div>
                    <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:15px;color:#1D1935;line-height:1.5;margin:0 0 12px 0;">
                      Your registration for <strong style="color:#2D1B69;">HACKNOVA 2027</strong> has been successfully confirmed! &#127881;
                    </div>
                    <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:13px;color:#3A3550;line-height:1.6;margin:0 0 12px 0;">
                      We&rsquo;re excited to have you on board for this 48-hour online innovation challenge organized by the AWS Student Builder Group, Chandigarh University &ndash; Uttar Pradesh.
                    </div>
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td style="background-color:#F5EFFC;border:1px solid #DFD1F3;border-radius:6px;padding:6px 12px;font-family:'Courier New',Courier,monospace;font-size:12px;color:#4B1286;font-weight:700;">
                          Registration ID: <span style="color:#14122B;">{{registration_id}}</span>
                        </td>
                      </tr>
                    </table>
                  </td>

                  <!-- Right Column: Laptop & Colorful Mosaic Illustration -->
                  <td width="41%" valign="middle" align="right" class="stack-col laptop-cell" style="padding-left:6px;">
                    <img src="${a.laptop}" width="228" alt="Coding laptop and cloud illustration" class="laptop-img" style="display:block;width:228px;max-width:100%;height:auto;border:0;margin-left:auto;" />
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 4. FOUR-COLUMN EVENT INFORMATION STRIP -->
          <tr>
            <td class="section-pad" style="padding:4px 24px 20px 24px;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7F3FC;border:1px solid #E5DAF3;border-radius:12px;">
                <tr>
                  <!-- Duration -->
                  <td width="20%" valign="middle" class="info-col" style="padding:13px 6px 13px 10px;border-right:1px solid #DFD2F0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:6px;">
                          <img src="${a.calendar}" width="24" height="24" alt="Duration" style="display:block;width:24px;height:24px;border:0;" />
                        </td>
                        <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.3;">
                          <div style="font-size:10.5px;font-weight:800;color:#14122B;">Duration</div>
                          <div style="font-size:10px;color:#3A3550;">48 Hours<br/>(Online)</div>
                        </td>
                      </tr>
                    </table>
                  </td>

                  <!-- Team Size -->
                  <td width="22%" valign="middle" class="info-col" style="padding:13px 6px;border-right:1px solid #DFD2F0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:6px;">
                          <img src="${a.team}" width="24" height="24" alt="Team Size" style="display:block;width:24px;height:24px;border:0;" />
                        </td>
                        <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.3;">
                          <div style="font-size:10.5px;font-weight:800;color:#14122B;">Team Size</div>
                          <div style="font-size:10px;color:#3A3550;white-space:nowrap;">2&ndash;3 Members</div>
                        </td>
                      </tr>
                    </table>
                  </td>

                  <!-- Registration Fee -->
                  <td width="26%" valign="middle" class="info-col-3" style="padding:13px 6px;border-right:1px solid #DFD2F0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:6px;">
                          <img src="${a.rupee}" width="24" height="24" alt="Registration Fee" style="display:block;width:24px;height:24px;border:0;" />
                        </td>
                        <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.3;">
                          <div style="font-size:10.5px;font-weight:800;color:#14122B;white-space:nowrap;">Registration Fee</div>
                          <div style="font-size:10px;color:#3A3550;white-space:nowrap;">&#8377;200 per Team</div>
                        </td>
                      </tr>
                    </table>
                  </td>

                  <!-- Rounds -->
                  <td width="32%" valign="middle" class="info-col-last" style="padding:13px 8px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:6px;">
                          <img src="${a.bolt}" width="24" height="24" alt="Rounds" style="display:block;width:24px;height:24px;border:0;" />
                        </td>
                        <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.3;">
                          <div style="font-size:10.5px;font-weight:800;color:#14122B;">Rounds</div>
                          <div style="font-size:9.5px;color:#3A3550;white-space:nowrap;">Round 1: PPT Submission<br/>Round 2: Final Round</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 5. WHAT'S NEXT SECTION -->
          <tr>
            <td class="section-pad" style="padding:4px 28px 24px 28px;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <!-- Left Badge Card -->
                  <td width="39%" valign="middle" class="next-card-col" style="padding-right:16px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F5EFFB;border-radius:10px;">
                      <tr>
                        <td align="center" valign="middle" style="padding:18px 14px;">
                          <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                            <tr>
                              <td valign="middle" style="padding-right:10px;">
                                <img src="${a.clipboard}" width="36" height="36" alt="Checklist" style="display:block;width:36px;height:36px;border:0;" />
                              </td>
                              <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:19px;font-weight:800;color:#14122B;white-space:nowrap;">
                                What&rsquo;s Next?
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                    </table>
                  </td>

                  <!-- Thin vertical divider -->
                  <td width="1" valign="middle" class="next-divider" style="background-color:#DDD1EE;width:1px;font-size:0;line-height:0;">&nbsp;</td>

                  <!-- Right Bullets -->
                  <td width="60%" valign="middle" class="next-list-col" style="padding-left:20px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:13px;color:#2A263D;line-height:1.55;">
                      <tr>
                        <td width="16" valign="top" style="padding:3px 0;color:#7A28B8;font-size:15px;line-height:1.2;">&#9679;</td>
                        <td valign="top" style="padding:3px 0;">Prepare your solution as per the selected theme.</td>
                      </tr>
                      <tr>
                        <td width="16" valign="top" style="padding:3px 0;color:#7A28B8;font-size:15px;line-height:1.2;">&#9679;</td>
                        <td valign="top" style="padding:3px 0;">Submit your PPT for Round 1 within the given timeline.</td>
                      </tr>
                      <tr>
                        <td width="16" valign="top" style="padding:3px 0;color:#7A28B8;font-size:15px;line-height:1.2;">&#9679;</td>
                        <td valign="top" style="padding:3px 0;">Shortlisted teams will move to the final round.</td>
                      </tr>
                      <tr>
                        <td width="16" valign="top" style="padding:3px 0;color:#7A28B8;font-size:15px;line-height:1.2;">&#9679;</td>
                        <td valign="top" style="padding:3px 0;">Keep an eye on your email for further updates.</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 6. ORANGE CTA BUTTON -->
          <tr>
            <td align="center" style="padding:2px 28px 20px 28px;background-color:#FFFFFF;">
              <!--[if mso]>
              <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="{{event_url}}" style="height:48px;v-text-anchor:middle;width:248px;" arcsize="50%" strokecolor="#F26F18" fillcolor="#F26F18">
                <w:anchorlock/>
                <center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">View Event Details &rarr;</center>
              </v:roundrect>
              <![endif]-->
              <!--[if !mso]><!-->
              <a href="{{event_url}}" target="_blank" rel="noopener noreferrer" class="cta-btn" style="display:inline-block;background-color:#F26F18;color:#FFFFFF;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:17px;font-weight:700;text-decoration:none;padding:13px 34px;border-radius:30px;box-shadow:0 4px 14px rgba(242,111,24,0.32);">
                View Event Details &nbsp;&rarr;
              </a>
              <!--<![endif]-->
            </td>
          </tr>

          <!-- 7. ORGANIZER SIGNATURE -->
          <tr>
            <td class="section-pad" style="padding:4px 28px 0 28px;background-color:#FFFFFF;">
              <div style="width:42px;height:2px;background-color:#7A28B8;font-size:0;line-height:0;margin-bottom:10px;">&nbsp;</div>
              <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:13px;color:#2D2944;line-height:1.5;">
                Regards,
              </div>
              <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14.5px;font-weight:800;color:#4B1286;line-height:1.4;margin-top:2px;">
                AWS Student Builder Group
              </div>
              <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;color:#2D2944;line-height:1.4;">
                Chandigarh University &ndash; Uttar Pradesh
              </div>
            </td>
          </tr>

          <!-- 8. PURPLE LUCKNOW RUMI DARWAZA WAVE FOOTER -->
          <tr>
            <td style="padding:0;margin:0;line-height:0;font-size:0;background-color:#FFFFFF;">
              <img src="${a.footer}" width="620" alt="Lucknow Rumi Darwaza decorative wave footer" style="display:block;width:100%;max-width:620px;height:auto;border:0;" />
            </td>
          </tr>
          <tr>
            <td style="background-color:#3B0B6E;padding:10px 24px 16px 24px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" valign="middle">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                      <tr>
                        <td class="footer-link-cell" valign="middle" style="padding:0 12px 0 0;">
                          <a href="mailto:awssbgchandigarhuniversity@gmail.com" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:11.5px;color:#FFFFFF;text-decoration:none;">
                            <img src="${a.mail}" width="14" height="14" alt="" style="display:inline-block;vertical-align:middle;margin-right:6px;border:0;width:14px;height:14px;" /><span style="vertical-align:middle;">awssbgchandigarhuniversity@gmail.com</span>
                          </a>
                        </td>
                        <td class="footer-pipe" valign="middle" style="color:#B494E0;font-size:12px;padding:0 10px 0 0;">|</td>
                        <td class="footer-link-cell" valign="middle">
                          <a href="https://www.awssbgcuup.tech" target="_blank" rel="noopener noreferrer" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:11.5px;color:#FFFFFF;text-decoration:none;">
                            <img src="${a.globe}" width="14" height="14" alt="" style="display:inline-block;vertical-align:middle;margin-right:6px;border:0;width:14px;height:14px;" /><span style="vertical-align:middle;">www.awssbgcuup.tech</span>
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding-top:8px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:10px;color:#CCB6EB;line-height:1.4;">
                    This confirmation was sent to {{recipient_email}} for HACKNOVA 2027.
                  </td>
                </tr>
              </table>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Raw reusable HTML template string preserving {{team_name}}, {{registration_id}},
 * {{event_url}}, and {{recipient_email}} placeholders.
 */
export const HACKNOVA_REGISTRATION_EMAIL_HTML_TEMPLATE = buildHacknovaRegistrationEmailTemplate('hosted');

/**
 * Renders the final personalized HTML email by safely escaping dynamic values.
 */
export function renderHacknovaRegistrationEmail(
  params: HacknovaRegistrationEmailParams,
  options?: { assetMode?: HacknovaEmailAssetMode; localBaseDir?: string }
): string {
  const mode = options?.assetMode || 'cid';
  const raw = buildHacknovaRegistrationEmailTemplate(mode, options?.localBaseDir);
  return raw
    .replaceAll('{{team_name}}', escapeHtml(params.teamName))
    .replaceAll('{{registration_id}}', escapeHtml(params.registrationId))
    .replaceAll('{{event_url}}', sanitizeHref(params.eventUrl))
    .replaceAll('{{recipient_email}}', escapeHtml(params.recipientEmail));
}

/**
 * Loads individual PNG image assets as Resend inline CID attachments so the email
 * renders crisply in Gmail/Outlook without relying on local paths or external temp URLs.
 */
export function getHacknovaEmailCidAttachments(publicDir?: string): HacknovaEmailAttachment[] {
  const base = publicDir || path.join(process.cwd(), 'public', 'images', 'email');
  const attachments: HacknovaEmailAttachment[] = [];
  for (const item of HACKNOVA_EMAIL_ASSET_FILES) {
    const filePath = path.join(base, item.filename);
    if (fs.existsSync(filePath)) {
      attachments.push({
        filename: item.filename,
        content: fs.readFileSync(filePath),
        contentType: item.contentType,
        contentId: item.cid,
      });
    }
  }
  return attachments;
}

export interface HacknovaEmailDetailRow {
  label: string;
  valueHtml: string;
}

export interface HacknovaBrandedEmailParams {
  pageTitle: string;
  preheader: string;
  badgeLabel?: string;
  badgeTone?: 'purple' | 'orange' | 'green';
  greetingHtml: string;
  leadHtml: string;
  subcopyHtml?: string;
  heroPillHtml?: string;
  showLaptop?: boolean;
  /** Optional custom highlight block rendered below the hero section (e.g. OTP box, receipt table, Meet card). */
  featureBlockHtml?: string;
  /** Optional 4-column approved event info strip. */
  showEventInfoStrip?: boolean;
  /** Optional "What's Next?" card + bullet list. */
  nextSectionTitle?: string;
  nextBullets?: string[];
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
  recipientEmail: string;
}

const BADGE_STYLES: Record<'purple' | 'orange' | 'green', { bg: string; border: string; color: string }> = {
  purple: { bg: '#F5EFFC', border: '#D9C6F2', color: '#5A1CA0' },
  orange: { bg: '#FFF3E8', border: '#FBD2B2', color: '#C75308' },
  green: { bg: '#ECFDF3', border: '#B9EBD0', color: '#13733B' },
};

/**
 * Shared responsive table-based shell matching the approved HACKNOVA 2027
 * registration confirmation design system (header, logos, wordmark, palette,
 * laptop illustration, info strip, CTA, signature, Lucknow Rumi Darwaza footer).
 * Does NOT alter the approved registration confirmation template above.
 */
export function renderHacknovaBrandedEmail(
  params: HacknovaBrandedEmailParams,
  options?: { assetMode?: HacknovaEmailAssetMode; localBaseDir?: string }
): string {
  const mode = options?.assetMode || 'cid';
  const a = resolveAssetUrls(mode, options?.localBaseDir);
  const badgeTone = params.badgeTone || 'purple';
  const badgeStyle = BADGE_STYLES[badgeTone];
  const showLaptop = params.showLaptop !== false;
  const safeCtaUrl = params.ctaUrl ? sanitizeHref(params.ctaUrl) : '';
  const safeRecipient = escapeHtml(params.recipientEmail);
  const footerNote =
    params.footerNote || `This message was sent to ${safeRecipient} for HACKNOVA 2027.`;

  const heroLeftWidth = showLaptop ? '59%' : '100%';
  const badgeHtml = params.badgeLabel
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 10px 0;">
        <tr>
          <td style="background-color:${badgeStyle.bg};border:1px solid ${badgeStyle.border};border-radius:999px;padding:4px 12px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:10px;font-weight:800;letter-spacing:1.1px;text-transform:uppercase;color:${badgeStyle.color};">
            ${escapeHtml(params.badgeLabel)}
          </td>
        </tr>
      </table>`
    : '';

  const eventInfoStripHtml = params.showEventInfoStrip
    ? `<!-- FOUR-COLUMN EVENT INFORMATION STRIP -->
          <tr>
            <td class="section-pad" style="padding:4px 24px 20px 24px;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7F3FC;border:1px solid #E5DAF3;border-radius:12px;">
                <tr>
                  <td width="20%" valign="middle" class="info-col" style="padding:13px 6px 13px 10px;border-right:1px solid #DFD2F0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:6px;">
                          <img src="${a.calendar}" width="24" height="24" alt="Duration" style="display:block;width:24px;height:24px;border:0;" />
                        </td>
                        <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.3;">
                          <div style="font-size:10.5px;font-weight:800;color:#14122B;">Duration</div>
                          <div style="font-size:10px;color:#3A3550;">48 Hours<br/>(Online)</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td width="22%" valign="middle" class="info-col" style="padding:13px 6px;border-right:1px solid #DFD2F0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:6px;">
                          <img src="${a.team}" width="24" height="24" alt="Team Size" style="display:block;width:24px;height:24px;border:0;" />
                        </td>
                        <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.3;">
                          <div style="font-size:10.5px;font-weight:800;color:#14122B;">Team Size</div>
                          <div style="font-size:10px;color:#3A3550;white-space:nowrap;">2&ndash;3 Members</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td width="26%" valign="middle" class="info-col-3" style="padding:13px 6px;border-right:1px solid #DFD2F0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:6px;">
                          <img src="${a.rupee}" width="24" height="24" alt="Registration Fee" style="display:block;width:24px;height:24px;border:0;" />
                        </td>
                        <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.3;">
                          <div style="font-size:10.5px;font-weight:800;color:#14122B;white-space:nowrap;">Registration Fee</div>
                          <div style="font-size:10px;color:#3A3550;white-space:nowrap;">&#8377;200 per Team</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td width="32%" valign="middle" class="info-col-last" style="padding:13px 8px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right:6px;">
                          <img src="${a.bolt}" width="24" height="24" alt="Rounds" style="display:block;width:24px;height:24px;border:0;" />
                        </td>
                        <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.3;">
                          <div style="font-size:10.5px;font-weight:800;color:#14122B;">Rounds</div>
                          <div style="font-size:9.5px;color:#3A3550;white-space:nowrap;">Round 1: PPT Submission<br/>Round 2: Final Round</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>`
    : '';

  const nextSectionHtml =
    params.nextBullets && params.nextBullets.length > 0
      ? `<!-- WHAT'S NEXT SECTION -->
          <tr>
            <td class="section-pad" style="padding:4px 28px 24px 28px;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="39%" valign="middle" class="next-card-col" style="padding-right:16px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F5EFFB;border-radius:10px;">
                      <tr>
                        <td align="center" valign="middle" style="padding:18px 14px;">
                          <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                            <tr>
                              <td valign="middle" style="padding-right:10px;">
                                <img src="${a.clipboard}" width="36" height="36" alt="Checklist" style="display:block;width:36px;height:36px;border:0;" />
                              </td>
                              <td valign="middle" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:18px;font-weight:800;color:#14122B;white-space:nowrap;">
                                ${escapeHtml(params.nextSectionTitle || "What's Next?")}
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td width="1" valign="middle" class="next-divider" style="background-color:#DDD1EE;width:1px;font-size:0;line-height:0;">&nbsp;</td>
                  <td width="60%" valign="middle" class="next-list-col" style="padding-left:20px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:13px;color:#2A263D;line-height:1.55;">
                      ${params.nextBullets
                        .map(
                          (b) => `<tr>
                        <td width="16" valign="top" style="padding:3px 0;color:#7A28B8;font-size:15px;line-height:1.2;">&#9679;</td>
                        <td valign="top" style="padding:3px 0;">${b}</td>
                      </tr>`
                        )
                        .join('')}
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>`
      : '';

  const ctaHtml =
    params.ctaLabel && safeCtaUrl
      ? `<!-- ORANGE CTA BUTTON -->
          <tr>
            <td align="center" style="padding:2px 28px 22px 28px;background-color:#FFFFFF;">
              <!--[if mso]>
              <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${safeCtaUrl}" style="height:48px;v-text-anchor:middle;width:260px;" arcsize="50%" strokecolor="#F26F18" fillcolor="#F26F18">
                <w:anchorlock/>
                <center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">${escapeHtml(params.ctaLabel)} &rarr;</center>
              </v:roundrect>
              <![endif]-->
              <!--[if !mso]><!-->
              <a href="${safeCtaUrl}" target="_blank" rel="noopener noreferrer" class="cta-btn" style="display:inline-block;background-color:#F26F18;color:#FFFFFF;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:16px;font-weight:700;text-decoration:none;padding:13px 34px;border-radius:30px;box-shadow:0 4px 14px rgba(242,111,24,0.32);">
                ${escapeHtml(params.ctaLabel)} &nbsp;&rarr;
              </a>
              <!--<![endif]-->
            </td>
          </tr>`
      : '';

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(params.pageTitle)}</title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <style type="text/css">
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
    table { border-collapse: collapse !important; }
    body { margin: 0 !important; padding: 0 !important; width: 100% !important; background-color: #F3EEF9; }

    @media only screen and (max-width: 600px) {
      html, body { overflow-x: hidden !important; width: 100% !important; max-width: 100% !important; }
      .email-container { width: 100% !important; max-width: 100% !important; min-width: 0 !important; border-radius: 0 !important; }
      .outer-pad { padding: 0 !important; }
      .section-pad { padding-left: 16px !important; padding-right: 16px !important; box-sizing: border-box !important; }
      .wordmark-img { width: 100% !important; max-width: 300px !important; }
      .subtitle-text { font-size: 14px !important; }
      .logo-cell { display: block !important; width: 100% !important; text-align: center !important; border-right: 0 !important; padding: 7px 0 !important; box-sizing: border-box !important; }
      .logo-sep { display: none !important; }
      .stack-col { display: block !important; width: 100% !important; max-width: 100% !important; box-sizing: border-box !important; }
      .laptop-cell { padding: 18px 0 0 0 !important; text-align: center !important; }
      .laptop-img { width: 220px !important; max-width: 78% !important; margin: 0 auto !important; }
      .info-col, .info-col-3 { display: block !important; width: 100% !important; border-right: 0 !important; border-bottom: 1px solid #E5DAF3 !important; box-sizing: border-box !important; padding: 12px 14px !important; }
      .info-col-last { display: block !important; width: 100% !important; border-right: 0 !important; border-bottom: 0 !important; box-sizing: border-box !important; padding: 12px 14px !important; }
      .next-card-col { display: block !important; width: 100% !important; padding-right: 0 !important; padding-bottom: 14px !important; box-sizing: border-box !important; }
      .next-divider { display: none !important; }
      .next-list-col { display: block !important; width: 100% !important; padding-left: 0 !important; box-sizing: border-box !important; }
      .detail-label { display: block !important; width: 100% !important; padding-bottom: 2px !important; }
      .detail-val { display: block !important; width: 100% !important; padding-bottom: 8px !important; word-break: break-word !important; }
      .otp-code { font-size: 30px !important; letter-spacing: 8px !important; }
      .footer-link-cell { display: block !important; width: 100% !important; text-align: center !important; padding: 4px 0 !important; word-break: break-all !important; }
      .footer-pipe { display: none !important; }
      .cta-btn { padding: 13px 24px !important; font-size: 15px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#F3EEF9;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1A1530;">
  <div style="display:none;font-size:1px;color:#F3EEF9;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">
    ${escapeHtml(params.preheader)}
  </div>

  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F3EEF9;">
    <tr>
      <td align="center" class="outer-pad" style="padding:24px 12px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="email-container" style="width:100%;max-width:620px;background-color:#FFFFFF;border-radius:10px;overflow:hidden;border:1px solid #E8E0F4;box-shadow:0 8px 28px rgba(75,18,134,0.08);">
          <!-- Top Purple Accent Bar -->
          <tr>
            <td style="height:4px;background-color:#6A22B0;font-size:0;line-height:0;">&nbsp;</td>
          </tr>

          <!-- 1. THREE-LOGO HEADER BAR -->
          <tr>
            <td class="section-pad" style="padding:20px 28px 14px 28px;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="35%" align="center" valign="middle" class="logo-cell" style="padding:4px 10px 4px 0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                      <tr>
                        <td valign="middle" style="padding-right:5px;">
                          <img src="${a.cuLogo}" width="44" alt="Chandigarh University Logo" style="display:block;width:44px;height:auto;border:0;" />
                        </td>
                        <td valign="middle" align="left" style="font-family:Arial,Helvetica,sans-serif;line-height:1.08;">
                          <div style="font-size:11px;font-weight:900;color:#DC1F26;letter-spacing:0.2px;">CHANDIGARH</div>
                          <div style="font-size:12px;font-weight:900;color:#14122B;letter-spacing:0.2px;border-bottom:1.5px solid #DC1F26;padding-bottom:2px;margin-bottom:2px;">UNIVERSITY</div>
                          <div style="font-size:8.5px;font-weight:800;color:#DC1F26;letter-spacing:0.4px;">UTTAR PRADESH</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td width="1" valign="middle" class="logo-sep" style="background-color:#23203A;font-size:0;line-height:0;width:1px;">&nbsp;</td>
                  <td width="40%" align="center" valign="middle" class="logo-cell" style="padding:4px 12px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                      <tr>
                        <td valign="middle" style="padding-right:9px;">
                          <img src="${a.mosaic}" width="40" height="40" alt="AWS Student Builder Group" style="display:block;width:40px;height:40px;border:0;" />
                        </td>
                        <td valign="middle" align="left" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;line-height:1.15;">
                          <div style="font-size:11px;font-weight:800;color:#14122B;">AWS Student</div>
                          <div style="font-size:11px;font-weight:800;color:#14122B;">Builder Group</div>
                          <div style="font-size:8.5px;font-weight:600;color:#2D2944;margin-top:2px;">Chandigarh University</div>
                          <div style="font-size:8.5px;font-weight:600;color:#2D2944;">Uttar Pradesh</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td width="1" valign="middle" class="logo-sep" style="background-color:#23203A;font-size:0;line-height:0;width:1px;">&nbsp;</td>
                  <td width="24%" align="center" valign="middle" class="logo-cell" style="padding:4px 0 4px 10px;">
                    <img src="${a.awsLogo}" width="66" alt="AWS" style="display:block;width:66px;height:auto;margin:0 auto;border:0;" />
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 2. HERO HEADING: HACKNOVA 2027 -->
          <tr>
            <td align="center" class="section-pad" style="padding:12px 24px 6px 24px;background-color:#FFFFFF;">
              <img src="${a.wordmark}" width="380" alt="HACKNOVA" class="wordmark-img" style="display:block;width:100%;max-width:380px;height:auto;margin:0 auto;border:0;" />
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 24px 4px 24px;background-color:#FFFFFF;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                <tr>
                  <td valign="middle" style="padding-right:10px;">
                    <div style="width:52px;height:1.5px;background-color:#1A1530;font-size:0;line-height:0;">&nbsp;</div>
                  </td>
                  <td valign="middle" style="font-family:Arial,Helvetica,sans-serif;font-size:26px;font-weight:900;font-style:italic;color:#F57116;letter-spacing:3px;line-height:1;">
                    2027
                  </td>
                  <td valign="middle" style="padding-left:10px;">
                    <div style="width:52px;height:1.5px;background-color:#1A1530;font-size:0;line-height:0;">&nbsp;</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" class="subtitle-text" style="padding:4px 24px 20px 24px;background-color:#FFFFFF;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:16px;font-weight:600;color:#1C1833;letter-spacing:0.1px;">
              A 48-Hour Online Innovation Challenge
            </td>
          </tr>

          <!-- 3. PURPOSE-SPECIFIC HERO COPY + LAPTOP ILLUSTRATION -->
          <tr>
            <td class="section-pad" style="padding:4px 28px 18px 28px;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="${heroLeftWidth}" valign="middle" class="stack-col" style="padding:4px ${showLaptop ? '14px' : '0'} 4px 16px;border-left:3.5px solid #7A28B8;">
                    ${badgeHtml}
                    <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:22px;font-weight:800;color:#14122B;line-height:1.25;margin:0 0 10px 0;">
                      ${params.greetingHtml}
                    </div>
                    <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14.5px;color:#1D1935;line-height:1.55;margin:0 ${params.subcopyHtml || params.heroPillHtml ? '0 10px 0' : ''};">
                      ${params.leadHtml}
                    </div>
                    ${
                      params.subcopyHtml
                        ? `<div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:13px;color:#3A3550;line-height:1.6;margin:0 ${params.heroPillHtml ? '0 12px 0' : ''};">${params.subcopyHtml}</div>`
                        : ''
                    }
                    ${params.heroPillHtml || ''}
                  </td>
                  ${
                    showLaptop
                      ? `<td width="41%" valign="middle" align="right" class="stack-col laptop-cell" style="padding-left:6px;">
                    <img src="${a.laptop}" width="218" alt="Coding laptop and cloud illustration" class="laptop-img" style="display:block;width:218px;max-width:100%;height:auto;border:0;margin-left:auto;" />
                  </td>`
                      : ''
                  }
                </tr>
              </table>
            </td>
          </tr>

          ${
            params.featureBlockHtml
              ? `<!-- PURPOSE-SPECIFIC FEATURE BLOCK -->
          <tr>
            <td class="section-pad" style="padding:2px 28px 20px 28px;background-color:#FFFFFF;">
              ${params.featureBlockHtml}
            </td>
          </tr>`
              : ''
          }

          ${eventInfoStripHtml}
          ${nextSectionHtml}
          ${ctaHtml}

          <!-- ORGANIZER SIGNATURE -->
          <tr>
            <td class="section-pad" style="padding:4px 28px 0 28px;background-color:#FFFFFF;">
              <div style="width:42px;height:2px;background-color:#7A28B8;font-size:0;line-height:0;margin-bottom:10px;">&nbsp;</div>
              <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:13px;color:#2D2944;line-height:1.5;">
                Regards,
              </div>
              <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14.5px;font-weight:800;color:#4B1286;line-height:1.4;margin-top:2px;">
                AWS Student Builder Group
              </div>
              <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;color:#2D2944;line-height:1.4;">
                Chandigarh University &ndash; Uttar Pradesh
              </div>
            </td>
          </tr>

          <!-- PURPLE LUCKNOW RUMI DARWAZA WAVE FOOTER -->
          <tr>
            <td style="padding:0;margin:0;line-height:0;font-size:0;background-color:#FFFFFF;">
              <img src="${a.footer}" width="620" alt="Lucknow Rumi Darwaza decorative wave footer" style="display:block;width:100%;max-width:620px;height:auto;border:0;" />
            </td>
          </tr>
          <tr>
            <td style="background-color:#3B0B6E;padding:10px 24px 16px 24px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" valign="middle">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                      <tr>
                        <td class="footer-link-cell" valign="middle" style="padding:0 12px 0 0;">
                          <a href="mailto:awssbgchandigarhuniversity@gmail.com" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:11.5px;color:#FFFFFF;text-decoration:none;">
                            <img src="${a.mail}" width="14" height="14" alt="" style="display:inline-block;vertical-align:middle;margin-right:6px;border:0;width:14px;height:14px;" /><span style="vertical-align:middle;">awssbgchandigarhuniversity@gmail.com</span>
                          </a>
                        </td>
                        <td class="footer-pipe" valign="middle" style="color:#B494E0;font-size:12px;padding:0 10px 0 0;">|</td>
                        <td class="footer-link-cell" valign="middle">
                          <a href="https://www.awssbgcuup.tech" target="_blank" rel="noopener noreferrer" style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:11.5px;color:#FFFFFF;text-decoration:none;">
                            <img src="${a.globe}" width="14" height="14" alt="" style="display:inline-block;vertical-align:middle;margin-right:6px;border:0;width:14px;height:14px;" /><span style="vertical-align:middle;">www.awssbgcuup.tech</span>
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding-top:8px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:10px;color:#CCB6EB;line-height:1.4;">
                    ${footerNote}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Helper to render a crisp light-purple bordered details card table.
 */
export function buildHacknovaDetailCard(rows: HacknovaEmailDetailRow[], accentColor = '#6A22B0'): string {
  const rowHtml = rows
    .map(
      (row, idx) => `<tr>
        <td width="38%" valign="top" class="detail-label" style="padding:8px 10px 8px 0;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;color:#5A4B73;${idx < rows.length - 1 ? 'border-bottom:1px solid #EAE1F6;' : ''}">
          ${escapeHtml(row.label)}
        </td>
        <td width="62%" valign="top" class="detail-val" style="padding:8px 0;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;color:#14122B;line-height:1.45;${idx < rows.length - 1 ? 'border-bottom:1px solid #EAE1F6;' : ''}">
          ${row.valueHtml}
        </td>
      </tr>`
    )
    .join('');

  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7F3FC;border:1px solid #E5DAF3;border-top:3px solid ${accentColor};border-radius:10px;">
    <tr>
      <td style="padding:14px 18px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
          ${rowHtml}
        </table>
      </td>
    </tr>
  </table>`;
}
