import APIClient from '../../functions/APIClient';

const deleteVideo = async (videoId: string, ignore = false) => {
  let params = '';
  if (ignore) {
    params = '?ignore=true';
  }

  return APIClient(`/api/video/${videoId}/${params}`, {
    method: 'DELETE',
  });
};

export default deleteVideo;
