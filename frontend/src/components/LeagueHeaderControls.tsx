import { Link } from "react-router-dom";
import { useLeague } from "../context/LeagueContext";
import { LeagueLogoImage } from "./LeagueBrand";
import LeagueSwitcher from "./LeagueSwitcher";

export function LeagueHeaderControls({
  eventBrand,
  logoClassName = "h-11 w-11",
  className = "",
}: {
  eventBrand?: { accent?: string; name: string; logo: string | null; home: string; exit: string };
  logoClassName?: string;
  className?: string;
}) {
  const { league, config, leaguePath } = useLeague();

  return (
    <div className={`flex shrink-0 items-center gap-2 ${className}`}>
      <Link
        to={eventBrand?.home ?? leaguePath("/")}
        aria-label={`${eventBrand?.name ?? config.shortName} home`}
        className="rounded-lg focus:outline-none league-focus-ring"
      >
        <LeagueLogoImage league={league} eventBrand={eventBrand} className={logoClassName} />
      </Link>
      <LeagueSwitcher accent={eventBrand?.accent} exitTo={eventBrand?.exit} />
    </div>
  );
}
