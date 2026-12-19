export default function Twilight(){
  return <svg className="twilight" viewBox="0 0 420 130" aria-hidden="true">
    <defs>
      <linearGradient id="dusk" x2="0" y2="1">
        <stop stopColor="#52448f"/><stop offset=".68" stopColor="#da9fb5"/><stop offset="1" stopColor="#ffcfaa"/>
      </linearGradient>
      <linearGradient id="lake" x2="0" y2="1">
        <stop stopColor="#8880b4"/><stop offset="1" stopColor="#373759"/>
      </linearGradient>
      <clipPath id="vista"><rect x="10" y="6" width="400" height="118" rx="59"/></clipPath>
    </defs>
    <g clipPath="url(#vista)">
      <rect width="420" height="130" fill="url(#dusk)"/>
      <circle cx="263" cy="50" r="34" fill="#ffcfac" opacity=".16"/>
      <circle cx="263" cy="50" r="26" fill="#ffebcf"/>
      <path className="mist" fill="#ffe3ce" opacity=".5" d="M27 47h139q-13-5-42-4-13-13-32-3-38 0-65 7M232 57h145q-23-9-46-6-12-14-35-3-26 0-64 9"/>
      <path fill="#61538c" d="M0 90Q115 82 186 31h22Q265 78 420 90Z"/>
      <path fill="#f9dfef" d="M147 55l39-24h22l37 24-26-8 5 6-20-12-8 8-6-7-25 15 8-10Z"/>
      <path fill="#393762" d="M0 58q78 0 127 22l46 9H0M420 40q-48 4-96 26l-88 23h184"/>
      <path fill="url(#lake)" d="M0 88h420v42H0z"/>
      <path className="ripple" stroke="#ffdfd1" opacity=".75" strokeLinecap="round" d="M240 91h40m-23 5h28m-43 4h28m-11 6h14m-28 6h18"/>
      <path fill="#22243e" d="M0 66l81 24 39 3 48 11-72 2 130 20H0M420 67l-80 28-42 4 50 4-79 23h151"/>
      <g fill="#26253e" transform="translate(71 50)">
        <path d="M0 0q28 6 56 0l-4 6H4zM6 11h44v4H6zM11 5h5l-2 41H8zM40 5h5l3 41h-6zM26 5h4v8h-4z"/>
      </g>
      <path stroke="#343352" strokeWidth="1.6" fill="none" d="M305 29q6-2 10 3 3-6 9-6m-31 12q4-1 7 2 2-4 6-4"/>
    </g>
  </svg>;
}
