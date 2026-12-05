// The logo from the brand kit: the pixel X with its blue square, BJRN—VNTRS™ and the signature line (29 Oct 2026). Styled in app/v/[slug]/value.css.
export function BrandMark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <g fill="#F2F2F5"><rect x="0" y="8" width="8" height="8" /><rect x="16" y="8" width="8" height="8" /><rect x="8" y="16" width="8" height="8" /><rect x="0" y="24" width="8" height="8" /><rect x="16" y="24" width="8" height="8" /></g>
      <rect x="24" y="0" width="8" height="8" fill="#8ECDF7" />
    </svg>
  );
}

export function BrandLockup() {
  return (
    <div className="vp-lockup" aria-label="Bjoorn Ventures">
      <div className="vp-logo"><BrandMark /><span>BJRN—VNTRS<sup>™</sup></span></div>
      <p className="vp-sig">Bjoorn Ventures · Profitable (personal) brands</p>
    </div>
  );
}

export function BrandFoot({ site }: { site: string }) {
  return (
    <footer className="vp-foot">
      <BrandLockup />
      <nav>
        <a href="https://yourbrand.example" target="_blank" rel="noreferrer">{site}</a>
        <a href="https://www.instagram.com/your_handle" target="_blank" rel="noreferrer">Instagram: @bjoornventures</a>
      </nav>
    </footer>
  );
}
