import { useState } from 'react';
import { Link } from 'react-router';
import type { MyChannel } from '../../api/models';
import { Badge } from '../../ui/Badge';
import { Button, buttonClass } from '../../ui/Button';
import { EditChannelDialog } from './EditChannelDialog';

/**
 * What a channel's page adds for its owner: that it is theirs, Edit channel, and the way to the studio where its videos
 * are made. Shown only when the signed-in user's `GET /api/me/channel` is this channel.
 */
export function ChannelOwner({ channel }: { channel: MyChannel }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Badge tone="info" data-testid="channel-owner">
        Your channel
      </Badge>
      <Button size="sm" data-testid="edit-channel" onClick={() => setEditing(true)}>
        Edit channel
      </Button>
      <Link to="/studio" className={buttonClass({ variant: 'ghost', size: 'sm' })}>
        Studio
      </Link>
      {editing && <EditChannelDialog channel={channel} onClose={() => setEditing(false)} />}
    </div>
  );
}
