import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeApi, json, problem } from '../../test/fake-api';
import { formatDate } from '../../ui/format';
import {
  callsOf,
  edition,
  ENDED,
  ENDED_AT,
  fakeStudio,
  LOCKED,
  LOCKED_AT,
  MY_EDITIONS,
  MY_VIDEO,
  myEditions,
  myVideo,
  OPEN,
  renderManage,
  rowOf,
  SOLD_OUT,
  upload,
  UPLOADS,
} from './fixtures';

const DRAFT = myVideo({ status: 'Draft', publishedAt: null });

describe('a video, managed', () => {
  it('Shows_skeletons_while_the_video_loads', async () => {
    const api = fakeApi();
    api.hold(MY_VIDEO());
    renderManage();

    expect(await screen.findByRole('status', { name: 'Loading the video' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.queryByTestId('new-edition')).toBeNull();
  });

  it('The_video_is_read_by_its_own_id_with_its_description', async () => {
    const api = fakeStudio([]);
    renderManage();

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Bread Proofing on the Night Shift');
    expect(screen.getByTestId('manage-description')).toHaveTextContent('Dough that rises while the bakery sleeps.');
    // One read of this video, not a search through the whole list of my videos.
    expect(api.calls(MY_VIDEO())).toHaveLength(1);
    expect(callsOf(api)).not.toContain('GET /api/me/videos');
  });

  it('A_video_that_is_not_in_my_studio_says_so_and_reads_no_editions', async () => {
    const api = fakeApi();
    // Catalog's answer for someone else's video and for an unknown id alike.
    api.on(MY_VIDEO(), problem(404, { type: 'urn:newstore:problem:not-found', title: 'Video not found.' }));
    renderManage('v1');

    const notFound = await screen.findByTestId('manage-not-found');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('No such video in your studio.');
    expect(within(notFound).getByRole('link', { name: 'Back to the studio' })).toHaveAttribute('href', '/studio');
    expect(callsOf(api)).toEqual([MY_VIDEO()]);
  });

  it('My_video_that_did_not_load_offers_a_retry', async () => {
    const api = fakeApi();
    api.on(MY_VIDEO(), problem(503, { title: 'Service Unavailable' }));
    const { user } = renderManage();

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Could not load this video.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Service Unavailable');

    api.on(MY_VIDEO(), json(myVideo()));
    api.on(MY_EDITIONS, myEditions([]));
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Bread Proofing on the Night Shift');
  });

  it('A_401_from_my_video_asks_to_sign_in_and_offers_no_retry', async () => {
    const api = fakeApi();
    api.on(MY_VIDEO(), problem(401, { title: 'Unauthorized' }));
    renderManage();

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Sign in to manage your videos.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('A_401_from_the_editions_asks_to_sign_in_and_offers_no_retry', async () => {
    const api = fakeStudio();
    api.on(MY_EDITIONS, problem(401, { title: 'Unauthorized' }));
    renderManage();

    // The same words as when my video answers 401, under the video's own heading.
    expect(await screen.findByText('Sign in to manage your videos.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Bread Proofing on the Night Shift');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByTestId('new-edition')).toBeNull();
    expect(screen.queryByTestId('sales-total-sold')).toBeNull();
  });

  it('A_draft_says_why_it_cannot_be_sold_and_reads_no_editions', async () => {
    const api = fakeApi();
    api.on(MY_VIDEO(), json(DRAFT));
    api.on(UPLOADS, json([]));
    renderManage();

    const draft = await screen.findByTestId('manage-draft');
    expect(draft).toHaveTextContent('A draft cannot be sold');
    expect(await within(draft).findByText('This video has no file yet.')).toBeInTheDocument();
    expect(within(draft).getByRole('link', { name: 'Upload it in the studio' })).toHaveAttribute('href', '/studio');
    expect(screen.getByTestId('manage-status')).toHaveTextContent('Draft');
    expect(screen.queryByTestId('view-video-link')).toBeNull();
    expect(screen.queryByTestId('new-edition')).toBeNull();
    expect(screen.queryByTestId('refresh-editions')).toBeNull();
    // The video and its upload, and nothing about editions: a draft cannot be sold.
    expect(callsOf(api).sort()).toEqual([UPLOADS, MY_VIDEO()]);
  });

  it.each([
    ['Uploading', 'Its upload stopped partway.', 'Resume it in the studio'],
    ['Failed', 'Its file could not be processed.', 'Upload another in the studio'],
    ['Expired', 'Its upload ended before it finished.', 'Upload it in the studio'],
  ] as const)('A_draft_whose_upload_is_%s_says_what_to_do_in_the_studio', async (status, title, action) => {
    const api = fakeApi();
    api.on(MY_VIDEO(), json(DRAFT));
    api.on(UPLOADS, json([upload(status)]));
    renderManage();

    const draft = await screen.findByTestId('manage-draft');
    expect(await within(draft).findByText(title)).toBeInTheDocument();
    expect(within(draft).getByRole('link', { name: action })).toHaveAttribute('href', '/studio');
    expect(draft).toHaveTextContent('A draft cannot be sold');
  });

  it('A_draft_whose_file_is_being_converted_says_it_is_published_by_itself', async () => {
    const api = fakeApi();
    api.on(MY_VIDEO(), json(DRAFT));
    api.on(UPLOADS, json([upload('Processing')]));
    renderManage();

    const draft = await screen.findByTestId('manage-draft');
    expect(await within(draft).findByText('Its file is being converted.')).toBeInTheDocument();
    expect(draft).toHaveTextContent('published by itself');
    // Nothing to do in the studio: the page offers to look again.
    expect(within(draft).getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    expect(within(draft).queryByRole('link')).toBeNull();
  });

  it('A_draft_whose_file_is_ready_checks_again_and_shows_the_editions_once_catalog_published_it', async () => {
    // Media has published the upload; Catalog publishes the video when it has consumed that event, a moment later.
    const api = fakeStudio([OPEN]);
    api.on(MY_VIDEO(), json(DRAFT));
    api.on(UPLOADS, json([upload('Published')]));
    const { user } = renderManage();

    const draft = await screen.findByTestId('manage-draft');
    expect(await within(draft).findByText('Its file is ready; the video is being published.')).toBeInTheDocument();
    api.on(MY_VIDEO(), json(myVideo()));
    await user.click(within(draft).getByRole('button', { name: 'Check again' }));

    expect(await rowOf(OPEN.id)).toBeInTheDocument();
    expect(screen.queryByTestId('manage-draft')).toBeNull();
    expect(screen.getByTestId('manage-status')).toHaveTextContent('Published');
    expect(api.calls(MY_VIDEO())).toHaveLength(2);
  });

  it('A_draft_whose_uploads_did_not_load_keeps_the_general_message', async () => {
    const api = fakeApi();
    api.on(MY_VIDEO(), json(DRAFT));
    api.on(UPLOADS, problem(503, { title: 'Unavailable' }));
    renderManage();

    const draft = await screen.findByTestId('manage-draft');
    expect(await within(draft).findByText('Publish this video to sell copies of it.')).toBeInTheDocument();
    expect(within(draft).getByRole('link', { name: 'Open the studio' })).toHaveAttribute('href', '/studio');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('A_published_video_links_to_its_public_page', async () => {
    fakeStudio([]);
    renderManage();

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Bread Proofing on the Night Shift');
    expect(screen.getByTestId('manage-status')).toHaveTextContent('Published');
    expect(screen.getByTestId('view-video-link')).toHaveAttribute('href', '/videos/v1');
    expect(screen.getByRole('link', { name: 'Studio' })).toHaveAttribute('href', '/studio');
    await waitFor(() => expect(document.title).toBe('Manage Bread Proofing on the Night Shift · newstore'));
  });

  it('The_editions_are_one_read_of_inventorys_list_for_this_video', async () => {
    const api = fakeStudio();
    renderManage();

    await rowOf(ENDED.id);
    expect(screen.getAllByTestId('creator-edition')).toHaveLength(4);
    const [request, ...more] = api.calls(MY_EDITIONS);
    expect(more).toHaveLength(0);
    expect(request?.search.get('videoId')).toBe('v1');
    // Neither Catalog's copy of the list nor a read per edition.
    expect(callsOf(api).filter((call) => call.includes('editions'))).toEqual([MY_EDITIONS]);
  });

  it('Each_edition_shows_its_state_and_figures_from_inventory', async () => {
    fakeStudio();
    renderManage();

    const expected = [
      {
        e: OPEN,
        state: 'Open',
        chip: 'On sale',
        price: '4.99',
        sold: '0',
        left: '1000of 1000',
        revenue: '0.00',
        held: null,
      },
      {
        e: LOCKED,
        state: 'Locked',
        chip: 'On sale',
        price: '19.99',
        sold: '37',
        left: '60of 100',
        revenue: '739.63',
        held: '3',
      },
      {
        e: SOLD_OUT,
        state: 'SoldOut',
        chip: 'Sold out',
        price: '49.00',
        sold: '10',
        left: '0of 10',
        revenue: '490.00',
        held: null,
      },
      // Inventory still counts the copy a buyer is paying for after the sale ended.
      {
        e: ENDED,
        state: 'Ended',
        chip: 'Sale ended',
        price: '2.50',
        sold: '12',
        left: '0of 50',
        revenue: '30.00',
        held: '1',
      },
    ];
    for (const { e, state, chip, price, sold, left, revenue, held } of expected) {
      const row = await rowOf(e.id);
      const inRow = within(row);
      expect(row).toHaveAttribute('data-state', state);
      expect(row).toHaveAttribute('data-format', e.format);
      expect(inRow.getByTestId('edition-state')).toHaveTextContent(chip);
      expect(inRow.getByTestId('edition-price')).toHaveTextContent(price);
      expect(inRow.getByTestId('edition-sold')).toHaveTextContent(`Sold${sold}`);
      expect(inRow.getByTestId('edition-left')).toHaveTextContent(`Left${left}`);
      expect(inRow.getByTestId('edition-revenue')).toHaveTextContent(`Test revenue${revenue}`);
      if (held === null) {
        expect(inRow.queryByTestId('edition-held')).toBeNull();
      } else {
        expect(inRow.getByTestId('edition-held')).toHaveTextContent(`Held${held}`);
      }
    }
    expect(within(await rowOf(LOCKED.id)).getByText('DVD')).toBeInTheDocument();
  });

  it('The_video_shows_its_sales_totals_and_says_what_test_revenue_is', async () => {
    const api = fakeStudio();
    // Figures no arithmetic of the page could make: totals that are not the rows' sums (59 copies, 1,259.63), and a
    // row whose revenue is not its price × its copies sold (19.99 × 37 = 739.63). The page shows what Inventory sent.
    api.on(
      MY_EDITIONS,
      json({
        editions: [OPEN, { ...LOCKED, revenue: 700 }, SOLD_OUT, ENDED],
        totals: { copiesSold: 61, revenue: 1300 },
      }),
    );
    renderManage();

    expect(await screen.findByTestId('sales-total-sold')).toHaveTextContent('Copies sold61');
    expect(screen.getByTestId('sales-total-revenue')).toHaveTextContent('Test revenue1,300.00');
    expect(within(await rowOf(LOCKED.id)).getByTestId('edition-revenue')).toHaveTextContent('Test revenue700.00');
    expect(screen.getByTestId('sales-revenue-note')).toHaveTextContent(
      // ADR 0038's meaning of sold: since F3 (ADR 0013, "Amendment, 2026-12") a held copy whose payment came too late is
      // sold when one was still on the shelf, and refunded when another buyer has it, when the sale ended, or when the
      // buyer already holds or owns a copy of that edition.
      'Test revenue is copies sold × price, as Inventory counts it: a copy is sold once its reservation is confirmed after the buyer’s payment succeeded.',
    );
  });

  it('A_published_video_without_editions_offers_to_create_one', async () => {
    fakeStudio([]);
    renderManage();

    expect(await screen.findByText('Not for sale yet.')).toBeInTheDocument();
    expect(screen.getAllByTestId('new-edition')).toHaveLength(1);
    expect(screen.getByTestId('new-edition')).toHaveTextContent('New edition');
    expect(screen.queryByTestId('creator-edition')).toBeNull();
    // Nothing is for sale, so there are no totals to show.
    expect(screen.queryByTestId('sales-total-sold')).toBeNull();
  });

  it('Editions_that_did_not_load_offer_a_retry', async () => {
    const api = fakeStudio();
    api.on(MY_EDITIONS, problem(503, { title: 'Service Unavailable' }));
    const { user } = renderManage();

    expect(await screen.findByText('Could not load the editions.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).not.toHaveTextContent('Service Unavailable');
    expect(screen.queryByTestId('new-edition')).toBeNull();

    api.on(MY_EDITIONS, myEditions([OPEN, LOCKED, SOLD_OUT, ENDED]));
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await rowOf(LOCKED.id)).toHaveAttribute('data-state', 'Locked');
    expect(screen.getAllByTestId('creator-edition')).toHaveLength(4);
  });

  it('Only_an_open_edition_can_be_edited_and_a_locked_one_says_why', async () => {
    fakeStudio();
    renderManage();

    const open = within(await rowOf(OPEN.id));
    expect(open.getByTestId('edit-edition')).toBeInTheDocument();
    expect(open.getByTestId('end-sale')).toBeInTheDocument();
    // Nothing sold, nothing to list.
    expect(open.queryByTestId('show-copies')).toBeNull();
    expect(open.queryByTestId('edition-locked-note')).toBeNull();

    for (const id of [LOCKED.id, SOLD_OUT.id]) {
      const row = within(await rowOf(id));
      expect(row.queryByTestId('edit-edition')).toBeNull();
      expect(row.getByTestId('end-sale')).toBeInTheDocument();
      expect(row.getByTestId('show-copies')).toBeInTheDocument();
      expect(row.getByTestId('edition-locked-note')).toHaveTextContent(
        `The price and the number of copies are fixed: the first copy was reserved on ${formatDate(LOCKED_AT)}.`,
      );
    }
    expect(screen.getAllByTestId('edit-edition')).toHaveLength(1);
  });

  it('An_ended_edition_has_no_edit_and_no_end_sale', async () => {
    fakeStudio();
    renderManage();

    const ended = within(await rowOf(ENDED.id));
    expect(ended.queryByTestId('edit-edition')).toBeNull();
    expect(ended.queryByTestId('end-sale')).toBeNull();
    expect(ended.queryByTestId('edition-locked-note')).toBeNull();
    expect(ended.getByTestId('show-copies')).toBeInTheDocument();
    expect(ended.getByText(/The sale ended on/)).toHaveTextContent(`The sale ended on ${formatDate(ENDED_AT)}.`);
  });

  it('Refresh_reads_my_editions_again', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await rowOf(ENDED.id);
    expect(api.calls(MY_EDITIONS)).toHaveLength(1);

    // Meanwhile a buyer reserved a copy of the open edition, and an edition was created in another tab.
    const added = edition('e-added', { format: 'Dvd', price: 9 });
    const lockedNow = { ...OPEN, copiesLeft: 999, copiesHeld: 1, canChange: false, lockedAt: LOCKED_AT };
    api.on(MY_EDITIONS, myEditions([added, lockedNow, LOCKED, SOLD_OUT, ENDED]));
    await user.click(screen.getByTestId('refresh-editions'));

    expect(await rowOf(added.id)).toHaveAttribute('data-state', 'Open');
    await waitFor(async () => expect(await rowOf(OPEN.id)).toHaveAttribute('data-state', 'Locked'));
    expect(api.calls(MY_EDITIONS)).toHaveLength(2);
  });

  it('A_refresh_that_fails_keeps_the_editions_and_says_so', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await rowOf(ENDED.id);

    api.on(MY_EDITIONS, problem(503));
    await user.click(screen.getByTestId('refresh-editions'));

    expect(await screen.findByTestId('editions-refresh-error')).toHaveTextContent('Could not refresh the editions.');
    expect(screen.getAllByTestId('creator-edition')).toHaveLength(4);

    api.on(MY_EDITIONS, myEditions([OPEN, LOCKED, SOLD_OUT, ENDED]));
    await user.click(screen.getByTestId('refresh-editions'));
    await waitFor(() => expect(screen.queryByTestId('editions-refresh-error')).toBeNull());
  });
});
