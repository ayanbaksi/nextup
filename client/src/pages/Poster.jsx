import { useParams } from 'react-router-dom';
import { useVenue } from '../lib.js';
import NotFound from './NotFound.jsx';

export default function Poster() {
  const { slug } = useParams();
  const { snapshot, error } = useVenue(slug);
  if (error) return <NotFound message={error} />;
  if (!snapshot) return null;
  return (
    <main className="poster">
      <p className="poster__venue">{snapshot.venue.name}</p>
      <h1 className="display display--xl">Skip the waiting room</h1>
      <img src={`/api/venues/${slug}/qr.svg`} alt={`QR code to join the line at ${snapshot.venue.name}`} />
      <p className="poster__steps">Scan with your phone camera to get a token. We will call you on your phone when it is your turn.</p>
      <p className="poster__url">{`${window.location.host}/v/${slug}`}</p>
      <button className="btn btn--primary poster__print" onClick={() => window.print()}>
        Print this poster
      </button>
    </main>
  );
}
