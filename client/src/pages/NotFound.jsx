import { Link } from 'react-router-dom';
import { Brand } from '../components.jsx';

export default function NotFound({ message = 'This page does not exist.' }) {
  return (
    <main className="page page--narrow">
      <Brand />
      <h1 className="display">Wrong counter</h1>
      <p>{message}</p>
      <p>
        <Link to="/">Go to the NextUp home page</Link>
      </p>
    </main>
  );
}
