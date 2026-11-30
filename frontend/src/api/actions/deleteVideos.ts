import APIClient from '../../functions/APIClient';

const deleteVideos = async (videoIds: string[], ignore = false) => {
  let params = '';
  if (ignore) {
    params = '?ignore=true';
  }

  return APIClient(`/api/video/${params}`, {
    method: 'DELETE',
    body: { data: videoIds.map(youtube_id => ({ youtube_id })) },
  });
};

export default deleteVideos;
