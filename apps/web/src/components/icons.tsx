type IconName =
  | "arrow-left"
  | "chevron-down"
  | "clock"
  | "filter"
  | "paperclip"
  | "refresh"
  | "search"
  | "send"
  | "star"
  | "upload";

type Props = {
  name: IconName;
  size?: number;
  className?: string;
};

export default function Icon({ name, size = 18, className }: Props) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === "arrow-left" && (
        <>
          <path d="M19 12H5" />
          <path d="m12 19-7-7 7-7" />
        </>
      )}
      {name === "chevron-down" && <path d="m6 9 6 6 6-6" />}
      {name === "clock" && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </>
      )}
      {name === "filter" && <path d="M4 5h16l-6.5 7.5V19l-3 1v-7.5L4 5Z" />}
      {name === "paperclip" && (
        <path d="m8 12.5 6.7-6.7a3 3 0 0 1 4.2 4.2l-8.5 8.5a5 5 0 0 1-7.1-7.1l8.1-8.1" />
      )}
      {name === "refresh" && (
        <>
          <path d="M20 7v5h-5" />
          <path d="M4.9 9A7.5 7.5 0 0 1 18 6l2 2" />
          <path d="M4 17v-5h5" />
          <path d="M19.1 15A7.5 7.5 0 0 1 6 18l-2-2" />
        </>
      )}
      {name === "search" && (
        <>
          <circle cx="10.8" cy="10.8" r="6.8" />
          <path d="m16 16 4 4" />
        </>
      )}
      {name === "send" && <path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13" />}
      {name === "star" && (
        <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" />
      )}
      {name === "upload" && (
        <>
          <path d="M12 16V4" />
          <path d="m7 9 5-5 5 5" />
          <path d="M4 16v4h16v-4" />
        </>
      )}
    </svg>
  );
}
