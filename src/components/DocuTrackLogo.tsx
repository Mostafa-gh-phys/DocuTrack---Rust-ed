import React from 'react';

interface DocuTrackLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_STYLES = {
  sm: {
    container: 'rounded-none text-[19px]',
    leftBox: 'px-3 py-1.5',
    rightBox: 'px-3 py-1.5',
  },
  md: {
    container: 'rounded-none text-[25px] xl:text-[28px]',
    leftBox: 'px-3.5 py-1.5 xl:px-4 xl:py-2',
    rightBox: 'px-3.5 py-1.5 xl:px-4 xl:py-2',
  },
  lg: {
    container: 'rounded-none text-[32px]',
    leftBox: 'px-5 py-2.5',
    rightBox: 'px-5 py-2.5',
  },
};

export const DocuTrackLogo: React.FC<DocuTrackLogoProps> = ({
  size = 'md',
  className = '',
}) => {
  const s = SIZE_STYLES[size];

  return (
    <span
      data-testid="docutrack-wordmark-logo"
      aria-label="DocuTrack"
      role="img"
      className={`inline-flex items-stretch overflow-hidden rounded-none font-docutrack-logo leading-none select-none shrink-0 border border-black dark:border-white/40 shadow-[0_1px_3px_rgba(15,23,42,0.14)] ${s.container} ${className}`}
    >
      <span className={`inline-flex items-center justify-center rounded-none bg-black text-white ${s.leftBox}`}>
        Docu
      </span>
      <span className={`inline-flex items-center justify-center rounded-none bg-white text-black ${s.rightBox}`}>
        Track
      </span>
    </span>
  );
};
