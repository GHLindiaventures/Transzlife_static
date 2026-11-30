// Media library: every photo uploaded for the blog, with folders, alt text and where each one is used.
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { PageHead } from '../ui';
import MediaBrowser from '../cms/MediaBrowser';
import '../cms/editor.css';

export default function BlogMedia() {
  return (
    <>
      <Link to="/admin/blog" className="adm-back"><ArrowLeft size={16} /> All articles</Link>
      <PageHead title="Media library" sub="Photos for the blog. Each upload is checked, resized for phones and saved as WebP and AVIF; camera data such as location is removed." />
      <section className="adm-card is-flush"><MediaBrowser mode="manage" /></section>
    </>
  );
}
