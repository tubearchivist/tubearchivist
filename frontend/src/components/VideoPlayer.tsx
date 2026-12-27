import updateVideoProgressById from '../api/actions/updateVideoProgressById';
import { VideoChapter } from '../pages/Home';
import { SponsorBlockSegmentType, SponsorBlockType } from '../pages/Video';
import {
  Dispatch,
  Fragment,
  SetStateAction,
  SyntheticEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import formatTime from '../functions/formatTime';
import { useSearchParams } from 'react-router-dom';
import getApiUrl from '../configuration/getApiUrl';
import { VideoResponseType } from '../api/loader/loadVideoById';
import {
  Hotkey,
  StatusIndicator,
  useCreateTextTrack,
  useHotkey,
  type UseHotkeyOptions,
} from '@videojs/react';
import {
  usePlayer,
  Video as VideoJsVideo,
  VideoPlayer as VideoJsPlayer,
  VideoSkin,
} from '@videojs/react/video';
import '@videojs/react/video/skin.css';
import { AppSettingsConfigType } from '../api/loader/loadAppsettingsConfig';

const VIDEO_PLAYBACK_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3];

const CustomHotkey = (props: Pick<UseHotkeyOptions, 'keys' | 'onActivate' | 'action'>) => {
  useHotkey({ ...props, target: 'document', repeatable: false });
  return null;
};

const PlaybackSpeed = () => {
  const speed = usePlayer(state => state.playbackRate);
  return <>{speed}x</>;
};

type VideoTag = SyntheticEvent<HTMLVideoElement, Event>;

export type SkippedSegmentType = {
  from: number;
  to: number;
};

export type SponsorSegmentsSkippedType = Record<string, SkippedSegmentType>;

type Subtitle = {
  name: string;
  source: string;
  lang: string;
  media_url: string;
};

type SubtitlesProp = {
  subtitles: Subtitle[];
};

const Subtitles = ({ subtitles }: SubtitlesProp) => {
  return subtitles.map((subtitle: Subtitle) => {
    let label = subtitle.name;

    if (subtitle.source === 'auto') {
      label += ' - auto';
    }

    return (
      <track
        key={subtitle.name}
        label={label}
        kind="subtitles"
        srcLang={subtitle.lang}
        src={`${getApiUrl()}${subtitle.media_url}`}
      />
    );
  });
};

const Chapters = ({ chapters }: { chapters: VideoChapter[] }) => {
  useCreateTextTrack({ kind: 'chapters', cues: chapters });

  return null;
};

const handleTimeUpdate =
  (
    youtubeId: string,
    watched: boolean,
    sponsorBlock?: SponsorBlockType,
    setSponsorSegmentSkipped?: Dispatch<SetStateAction<SponsorSegmentsSkippedType>>,
    onWatchStateChanged?: (status: boolean) => void,
  ) =>
  async (videoTag: VideoTag) => {
    const currentTime = Number(videoTag.currentTarget.currentTime);

    if (sponsorBlock && sponsorBlock.segments) {
      sponsorBlock.segments.forEach((segment: SponsorBlockSegmentType) => {
        const actionType = segment.actionType;
        const doSkip = actionType == 'skip';
        const [from, to] = segment.segment;

        if (doSkip && currentTime >= from && currentTime <= from + 0.3) {
          videoTag.currentTarget.currentTime = to;

          setSponsorSegmentSkipped?.((segments: SponsorSegmentsSkippedType) => {
            return { ...segments, [segment.UUID]: { from, to } };
          });
        }

        if (currentTime > to + 10) {
          setSponsorSegmentSkipped?.((segments: SponsorSegmentsSkippedType) => {
            return { ...segments, [segment.UUID]: { from: 0, to: 0 } };
          });
        }
      });
    }

    if (currentTime < 10 && currentTime === Number(videoTag.currentTarget.duration)) return;
    if (Number((currentTime % 10).toFixed(1)) <= 0.2) {
      // Check progress every 10 seconds or else progress is checked a few times a second
      const videoProgressResponse = await updateVideoProgressById({
        youtubeId,
        currentProgress: currentTime,
      });

      const { data: videoProgressResponseData } = videoProgressResponse ?? {};

      if (videoProgressResponseData?.watched && watched !== videoProgressResponseData.watched) {
        onWatchStateChanged?.(true);
      }
    }
  };

type VideoPlayerProps = {
  video: VideoResponseType;
  appSettings: AppSettingsConfigType;
  sponsorBlock?: SponsorBlockType;
  embed?: boolean;
  autoplay?: boolean;
  onWatchStateChanged?: (status: boolean) => void;
  onVideoEnd?: () => void;
  seekToTimestamp?: number;
  setSeekToTimestamp?: (timestamp: number | undefined) => void;
};

const VideoPlayer = ({
  video,
  appSettings,
  sponsorBlock,
  embed,
  autoplay = false,
  onWatchStateChanged,
  onVideoEnd,
  seekToTimestamp,
  setSeekToTimestamp,
}: VideoPlayerProps) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (seekToTimestamp === undefined || !videoRef.current) {
      return;
    }

    const videoDuration = videoRef.current.duration;
    if (isNaN(videoDuration) || seekToTimestamp > videoDuration) {
      return;
    }

    videoRef.current.currentTime = seekToTimestamp;

    if (videoRef.current.paused) {
      videoRef.current.play();
    }
    if (setSeekToTimestamp) setSeekToTimestamp(undefined);
    window.scroll(0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekToTimestamp]);

  const [searchParams] = useSearchParams();
  const searchParamVideoProgress = searchParams.get('t');

  const volumeFromStorage = Number(localStorage.getItem('playerVolume') ?? 1);
  const playBackSpeedFromStorage = Number(localStorage.getItem('playerSpeed') || 1);

  const [skippedSegments, setSkippedSegments] = useState<SponsorSegmentsSkippedType>({});
  const [showHelpDialog, setShowHelpDialog] = useState(false);
  const [isTheaterMode, setIsTheaterMode] = useState(false);

  const videoId = video.youtube_id;
  const videoUrl = video.media_url;
  const videoThumbUrl = video.vid_thumb_url;
  const watched = video.player.watched;
  const duration = video.player.duration;
  const videoSubtitles = video.subtitles;

  let videoSrcProgress = Number(video.player?.position) > 0 ? Number(video.player?.position) : '';

  if (searchParamVideoProgress !== null) {
    videoSrcProgress = searchParamVideoProgress;
  }

  const resetSpeed = () => {
    if (videoRef.current) videoRef.current.playbackRate = 1;
  };

  const toggleHelp = () => {
    setShowHelpDialog(!showHelpDialog);
    if (!showHelpDialog) {
      setTimeout(() => setShowHelpDialog(false), 3000);
    }
  };

  const toggleTheaterMode = () => {
    setIsTheaterMode(!isTheaterMode);
  };

  const handleVideoEnd =
    (
      youtubeId: string,
      watched: boolean,
      setSponsorSegmentSkipped?: Dispatch<SetStateAction<SponsorSegmentsSkippedType>>,
    ) =>
    async (videoTag: VideoTag) => {
      const currentTime = Number(videoTag.currentTarget.currentTime);

      const videoProgressResponse = await updateVideoProgressById({
        youtubeId,
        currentProgress: currentTime,
      });

      const { data: videoProgressResponseData } = videoProgressResponse;

      if (videoProgressResponseData?.watched && watched !== videoProgressResponseData.watched) {
        onWatchStateChanged?.(true);
      }

      setSponsorSegmentSkipped?.((segments: SponsorSegmentsSkippedType) => {
        const keys = Object.keys(segments);

        keys.forEach(uuid => {
          segments[uuid] = { from: 0, to: 0 };
        });

        return segments;
      });

      onVideoEnd?.();
    };

  return (
    <>
      <div
        id="player"
        className={embed ? '' : `player-wrapper ${isTheaterMode ? 'theater-mode' : ''}`}
      >
        <div className={embed ? '' : `video-main ${isTheaterMode ? 'theater-mode' : ''}`}>
          <VideoJsPlayer
            poster={`${getApiUrl()}${videoThumbUrl}`}
            defaultPlaybackRates={VIDEO_PLAYBACK_SPEEDS}
          >
            {video.chapters && video.chapters.length > 0 && (
              <Chapters key={videoId} chapters={video.chapters} />
            )}
            <VideoSkin className="videojs-player-skin">
              <CustomHotkey keys="=" action="resetSpeed" onActivate={resetSpeed} />
              <CustomHotkey keys="?" onActivate={toggleHelp} />
              {!embed && (
                <CustomHotkey keys="t" action="toggleTheater" onActivate={toggleTheaterMode} />
              )}
              {isTheaterMode && (
                <CustomHotkey keys="Escape" action="toggleTheater" onActivate={toggleTheaterMode} />
              )}
              <Hotkey keys="f" action="toggleFullscreen" target="document" />
              <Hotkey keys="p" action="togglePaused" target="document" />
              <Hotkey keys="m" action="toggleMuted" target="document" />
              <Hotkey keys="c" action="toggleSubtitles" target="document" />
              <Hotkey keys=">" action="speedUp" target="document" />
              <Hotkey keys="<" action="speedDown" target="document" />
              {/* Player bindings precede the skin's 10-second defaults when focused. */}
              <Hotkey keys="ArrowLeft" action="seekStep" value={-5} />
              <Hotkey keys="ArrowRight" action="seekStep" value={5} />
              <Hotkey keys="ArrowLeft" action="seekStep" value={-5} target="document" />
              <Hotkey keys="ArrowRight" action="seekStep" value={5} target="document" />
              <VideoJsVideo
                ref={videoRef}
                key={`${getApiUrl()}${videoUrl}`}
                onVolumeChange={(videoTag: VideoTag) => {
                  localStorage.setItem('playerVolume', videoTag.currentTarget.volume.toString());
                }}
                onRateChange={(videoTag: VideoTag) => {
                  localStorage.setItem(
                    'playerSpeed',
                    videoTag.currentTarget.playbackRate.toString(),
                  );
                }}
                onLoadStart={(videoTag: VideoTag) => {
                  videoTag.currentTarget.volume = volumeFromStorage;
                  videoTag.currentTarget.playbackRate = Number(playBackSpeedFromStorage ?? 1);
                }}
                onTimeUpdate={handleTimeUpdate(
                  videoId,
                  watched,
                  sponsorBlock,
                  setSkippedSegments,
                  onWatchStateChanged,
                )}
                onPause={async (videoTag: VideoTag) => {
                  const currentTime = Number(videoTag.currentTarget.currentTime);

                  if (currentTime < 10 || currentTime > duration * 0.95) return;

                  await updateVideoProgressById({
                    youtubeId: videoId,
                    currentProgress: currentTime,
                  });
                }}
                onEnded={handleVideoEnd(videoId, watched)}
                autoPlay={autoplay}
                width="100%"
                playsInline
                id="video-item"
                crossOrigin="use-credentials"
              >
                <source
                  src={`${getApiUrl()}${videoUrl}#t=${videoSrcProgress}`}
                  type="video/mp4"
                  id="video-source"
                />
                {videoSubtitles && <Subtitles subtitles={videoSubtitles} />}
                {appSettings.downloads.enable_trickplay && (
                  <track
                    kind="metadata"
                    label="thumbnails"
                    src={`${getApiUrl()}/api/video/${videoId}/storyboard.vtt`}
                    default
                  />
                )}
              </VideoJsVideo>
              <div className="video-status-indicators" role="status">
                <StatusIndicator.Root
                  className="media-indicator"
                  actions={['speedUp', 'speedDown', 'resetSpeed', 'toggleTheater']}
                  deriveCustomStatus={({ action }) => {
                    if (action === 'toggleTheater') {
                      const label = isTheaterMode ? 'Normal mode' : 'Theater mode';
                      return { status: 'theater', label, value: null };
                    }
                    return { status: 'speed', label: 'Playback speed', value: null };
                  }}
                >
                  <StatusIndicator.Value
                    className="media-indicator-content"
                    render={(props, state) => (
                      <span {...props}>
                        {state.status === 'speed' ? <PlaybackSpeed /> : state.label}
                      </span>
                    )}
                  />
                </StatusIndicator.Root>
              </div>
            </VideoSkin>
          </VideoJsPlayer>
        </div>
      </div>

      <dialog className="video-modal" open={showHelpDialog}>
        <div className="video-modal-text">
          <table className="video-modal-table">
            <tbody>
              <tr>
                <td>Show help</td>
                <td>?</td>
              </tr>
              <tr>
                <td>Toggle pause play</td>
                <td>p</td>
              </tr>
              <tr>
                <td>Toggle mute</td>
                <td>m</td>
              </tr>
              <tr>
                <td>Toggle fullscreen</td>
                <td>f</td>
              </tr>
              {!embed && (
                <>
                  <tr>
                    <td>Toggle theater mode</td>
                    <td>t</td>
                  </tr>
                  <tr>
                    <td>Exit theater mode</td>
                    <td>Esc</td>
                  </tr>
                </>
              )}
              <tr>
                <td>Toggle subtitles (if available)</td>
                <td>c</td>
              </tr>
              <tr>
                <td>Increase speed</td>
                <td>&gt;</td>
              </tr>
              <tr>
                <td>Decrease speed</td>
                <td>&lt;</td>
              </tr>
              <tr>
                <td>Reset speed</td>
                <td>=</td>
              </tr>
              <tr>
                <td>Back 5 seconds</td>
                <td>←</td>
              </tr>
              <tr>
                <td>Forward 5 seconds</td>
                <td>→</td>
              </tr>
            </tbody>
          </table>

          <form className="video-modal-form" method="dialog">
            <button>Close</button>
          </form>
        </div>
      </dialog>

      <div className="sponsorblock" id="sponsorblock">
        {sponsorBlock?.is_enabled && (
          <>
            {sponsorBlock.segments.length == 0 && (
              <h4>
                This video doesn't have any sponsor segments added. To add a segment go to{' '}
                <u>
                  <a
                    href={`https://www.youtube.com/watch?v=${videoId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    this video on YouTube
                  </a>
                </u>{' '}
                and add a segment using the{' '}
                <u>
                  <a href="https://sponsor.ajay.app/" target="_blank" rel="noopener noreferrer">
                    SponsorBlock
                  </a>
                </u>{' '}
                extension.
              </h4>
            )}
            {sponsorBlock.has_unlocked && (
              <h4>
                This video has unlocked sponsor segments. Go to{' '}
                <u>
                  <a
                    href={`https://www.youtube.com/watch?v=${videoId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    this video on YouTube
                  </a>
                </u>{' '}
                and vote on the segments using the{' '}
                <u>
                  <a href="https://sponsor.ajay.app/" target="_blank" rel="noopener noreferrer">
                    SponsorBlock
                  </a>
                </u>{' '}
                extension.
              </h4>
            )}

            {Object.values(skippedSegments).map(({ from, to }, index) => {
              return (
                <Fragment key={`${from}-${to}-${index}`}>
                  {from !== 0 && to !== 0 && (
                    <h3>
                      Skipped sponsor segment from {formatTime(from)} to {formatTime(to)}.
                    </h3>
                  )}
                </Fragment>
              );
            })}
          </>
        )}
      </div>
    </>
  );
};

export default VideoPlayer;
