import Image from "next/image";
import logo from "./north-allegheny-logo.png";

/** The school district's own file, unchanged. Its "A" is black, so `.brand-mark` puts it on white. */
export function SchoolLogo() {
  return (
    <Image className="brand-mark" src={logo} alt="North Allegheny" loading="eager" unoptimized />
  );
}
