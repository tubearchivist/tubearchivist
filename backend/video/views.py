"""all API views for video endpoints"""

import math
import subprocess
from fractions import Fraction

from common.serializers import ErrorResponseSerializer
from common.src.helper import calc_is_watched
from common.src.ta_redis import RedisArchivist
from common.src.watched import WatchState
from common.views_base import AdminWriteOnly, ApiBaseView
from django.http import HttpResponse
from django.urls import reverse
from drf_spectacular.utils import OpenApiResponse, extend_schema
from playlist.src.index import YoutubePlaylist
from rest_framework.exceptions import APIException, NotFound
from rest_framework.response import Response
from task.tasks import extrac_dl
from video.serializers import (
    CommentItemSerializer,
    PlayerSerializer,
    PlaylistNavItemSerializer,
    VideoDeleteListSerializer,
    VideoDeleteQuerySerializer,
    VideoListQuerySerializer,
    VideoListSerializer,
    VideoProgressUpdateSerializer,
    VideoSerializer,
)
from video.src.index import YoutubeVideo
from video.src.query_building import QueryBuilder


class VideoApiListView(ApiBaseView):
    """resolves to /api/video/
    GET: returns list of videos
    params:
    - playlist:str=<playlist-id>
    - channel:str=<channel-id>
    - watch:enum=watched|unwatched|continue
    - sort:enum=published|downloaded|views|likes|duration|filesize
    - order:enum=asc|desc
    - type:enum=videos|streams|shorts
    - height:int=px
    DELETE: delete list of videos
    params:
    - ignore:bool=true|false, add deleted videos to the ignore list
    body: {"data": [{"youtube_id": "<video-id>"}]}
    """

    search_base = "ta_video/_search/"
    permission_classes = [AdminWriteOnly]

    @extend_schema(
        parameters=[VideoListQuerySerializer()],
        responses={
            200: VideoListSerializer(),
            400: OpenApiResponse(
                ErrorResponseSerializer(), description="bad request"
            ),
        },
    )
    def get(self, request):
        """get video list"""
        query_serializer = VideoListQuerySerializer(data=request.query_params)
        query_serializer.is_valid(raise_exception=True)
        validated_query = query_serializer.validated_data

        data = QueryBuilder(request.user.id, **validated_query).build_data()
        if data == {"query": {"bool": {"must": [None]}}}:
            # skip empty lookup
            return Response([])

        self.data = data
        self.get_document_list(request, progress_match=request.user.id)

        response_serializer = VideoListSerializer(self.response)

        return Response(response_serializer.data)

    @extend_schema(
        parameters=[VideoDeleteQuerySerializer()],
        request=VideoDeleteListSerializer(),
        responses={
            204: OpenApiResponse(description="videos deleted"),
        },
    )
    def delete(self, request):
        """delete video list"""
        query_serializer = VideoDeleteQuerySerializer(
            data=request.query_params
        )
        query_serializer.is_valid(raise_exception=True)
        data_serializer = VideoDeleteListSerializer(data=request.data)
        data_serializer.is_valid(raise_exception=True)
        ids = [i["youtube_id"] for i in data_serializer.validated_data["data"]]
        ignore = query_serializer.validated_data["ignore"]
        not_found = []

        for video_id in ids:
            try:
                YoutubeVideo(video_id).delete_media_file()
            except FileNotFoundError:
                # other exceptions break def without 'ignore'ing
                not_found.append(video_id)

        if ignore:
            extrac_dl.delay(" ".join(ids), status="ignore")

        if not_found:
            print(f"bulk delete: not found, skipped {not_found}")

        return Response(status=204)


class VideoApiView(ApiBaseView):
    """resolves to /api/video/<video_id>/
    GET: returns metadata dict of video
    """

    search_base = "ta_video/_doc/"
    permission_classes = [AdminWriteOnly]

    @extend_schema(
        responses={
            200: VideoSerializer(),
            404: OpenApiResponse(
                ErrorResponseSerializer(), description="video not found"
            ),
        },
    )
    def get(self, request, video_id):
        """get video"""
        self.get_document(video_id, progress_match=request.user.id)
        if not self.response:
            error = ErrorResponseSerializer({"error": "video not found"})
            return Response(error.data, status=404)

        serializer = VideoSerializer(self.response)
        return Response(serializer.data)

    @extend_schema(
        parameters=[VideoDeleteQuerySerializer()],
        responses={
            204: OpenApiResponse(description="video deleted"),
            404: OpenApiResponse(
                ErrorResponseSerializer(), description="video not found"
            ),
        },
    )
    def delete(self, request, video_id):
        """delete video"""
        query_serializer = VideoDeleteQuerySerializer(
            data=request.query_params
        )
        query_serializer.is_valid(raise_exception=True)
        ignore = query_serializer.validated_data["ignore"]
        not_found = False

        try:
            YoutubeVideo(video_id).delete_media_file()
        except FileNotFoundError:
            # other exceptions break def without 'ignore'ing
            not_found = True

        if ignore:
            extrac_dl.delay(video_id, status="ignore")

        if not_found:
            error = ErrorResponseSerializer({"error": "video not found"})
            return Response(error.data, status=404)

        return Response(status=204)


class VideoCommentView(ApiBaseView):
    """resolves to /api/video/<video_id>/comment/
    handle video comments
    GET: return all comments from video with reply threads
    """

    search_base = "ta_comment/_doc/"

    @extend_schema(
        responses={
            200: CommentItemSerializer(),
            404: OpenApiResponse(
                ErrorResponseSerializer(), description="video not found"
            ),
        }
    )
    def get(self, request, video_id):
        """get video comments"""
        # pylint: disable=unused-argument
        self.get_document(video_id)
        if self.status_code == 404:
            error = ErrorResponseSerializer({"error": "video not found"})
            return Response(error.data, status=404)

        serializer = CommentItemSerializer(self.response, many=True)

        return Response(serializer.data)


class VideoApiNavView(ApiBaseView):
    """resolves to /api/video/<video-id>/nav/
    GET: returns playlist nav
    """

    search_base = "ta_video/_doc/"

    @extend_schema(
        responses={
            200: PlaylistNavItemSerializer(),
            404: OpenApiResponse(
                ErrorResponseSerializer(), description="video not found"
            ),
        }
    )
    def get(self, request, video_id):
        # pylint: disable=unused-argument
        """get video playlist nav"""
        self.get_document(video_id)
        if self.status_code == 404:
            error = ErrorResponseSerializer({"error": "video not found"})
            return Response(error.data, status=404)

        playlist_nav = []

        if not self.response.get("playlist"):
            return Response(playlist_nav)

        for playlist_id in self.response["playlist"]:
            playlist = YoutubePlaylist(playlist_id)
            playlist.get_from_es()
            playlist.build_nav(video_id)
            if playlist.nav:
                playlist_nav.append(playlist.nav)

        response_serializer = PlaylistNavItemSerializer(
            playlist_nav, many=True
        )

        return Response(response_serializer.data)


class VideoProgressView(ApiBaseView):
    """resolves to /api/video/<video_id>/progress/
    handle progress status for video
    """

    search_base = "ta_video/_doc/"

    @staticmethod
    def _get_key(user_id: int, video_id: str) -> str:
        """redis key"""
        return f"{user_id}:progress:{video_id}"

    @extend_schema(
        request=VideoProgressUpdateSerializer(),
        responses={
            200: PlayerSerializer(),
            404: OpenApiResponse(
                ErrorResponseSerializer(), description="video not found"
            ),
        },
    )
    def post(self, request, video_id):
        """set video progress position in redis"""
        data_serializer = VideoProgressUpdateSerializer(data=request.data)
        data_serializer.is_valid(raise_exception=True)
        validated_data = data_serializer.validated_data

        self.get_document(video_id)
        if self.status_code == 404:
            error = ErrorResponseSerializer({"error": "video not found"})
            return Response(error.data, status=404)

        position = validated_data["position"]
        key = self._get_key(request.user.id, video_id)
        redis_con = RedisArchivist()
        current_progress = (
            redis_con.get_message_dict(key) or self.response["player"]
        )

        current_progress.update({"position": position, "youtube_id": video_id})
        watched = self._check_watched(request, video_id, current_progress)
        if watched:
            expire = 60
        else:
            expire = False

        current_progress.update({"watched": watched})
        if position > 5:
            redis_con.set_message(key, current_progress, expire=expire)

        response_serializer = PlayerSerializer(current_progress)

        return Response(response_serializer.data)

    def _check_watched(self, request, video_id, current_progress) -> bool:
        """check watched state"""
        if current_progress["watched"]:
            return True

        watched = calc_is_watched(
            current_progress["duration"], current_progress["position"]
        )
        if watched:
            WatchState(video_id, watched, request.user.id).change()

        return watched

    @extend_schema(
        responses={
            204: OpenApiResponse(description="video progress deleted"),
        }
    )
    def delete(self, request, video_id):
        """delete progress position"""
        key = self._get_key(request.user.id, video_id)
        RedisArchivist().del_message(key)

        return Response(status=204)


class VideoSimilarView(ApiBaseView):
    """resolves to /api/video/<video-id>/similar/
    GET: return max 6 videos similar to this
    """

    search_base = "ta_video/_search/"

    @extend_schema(
        responses=VideoSerializer(many=True),
    )
    def get(self, request, video_id):
        """get similar videos"""
        self.data = {
            "size": 6,
            "query": {
                "more_like_this": {
                    "fields": ["tags", "title"],
                    "like": {"_id": video_id},
                    "min_term_freq": 1,
                    "max_query_terms": 25,
                }
            },
        }
        self.get_document_list(request, pagination=False)
        serializer = VideoSerializer(self.response["data"], many=True)
        return Response(serializer.data)


class StoryboardBase(ApiBaseView):
    """Shared trickplay storyboard functionality."""

    WIDTH = 160
    HEIGHT = 90
    COLUMNS = 15
    ROWS = 15
    MIN_INTERVAL = 3

    @property
    def max_frames(self) -> int:
        """Maximum number of thumbnails per storyboard."""
        return self.COLUMNS * self.ROWS

    def get_interval(self, duration: float) -> Fraction:
        """Calculate adaptive sampling interval."""
        return max(
            Fraction(self.MIN_INTERVAL),
            Fraction(str(duration)) / self.max_frames,
        )

    def get_frame_count(self, duration: float) -> int:
        """Calculate number of populated thumbnails."""
        return min(
            self.max_frames,
            math.ceil(Fraction(str(duration)) / self.get_interval(duration)),
        )

    def get_coords(self, index: int) -> str:
        """Calculate thumbnail coordinates within sprite sheet."""
        x = (index % self.COLUMNS) * self.WIDTH
        y = (index // self.COLUMNS) * self.HEIGHT

        return f"{x},{y},{self.WIDTH},{self.HEIGHT}"

    def get_filters(self, duration: float) -> str:
        """Build FFmpeg filter chain."""
        fps = 1 / self.get_interval(duration)

        return ",".join(
            [
                f"fps={fps}:start_time=0:round=up",
                (
                    f"scale={self.WIDTH}:{self.HEIGHT}"
                    ":force_original_aspect_ratio=decrease"
                    ":force_divisible_by=2"
                    ":reset_sar=1"
                ),
                (
                    f"pad={self.WIDTH}:{self.HEIGHT}"
                    ":(ow-iw)/2:(oh-ih)/2:color=black"
                ),
                f"tile={self.COLUMNS}x{self.ROWS}",
            ]
        )

    def generate_image(self, video_path: str, duration: float) -> bytes:
        """Generate storyboard JPEG in memory."""
        command = [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-skip_frame",
            "nokey",
            "-i",
            video_path,
            "-map",
            "0:v:0",
            "-vf",
            self.get_filters(duration),
            "-frames:v",
            "1",
            "-c:v",
            "mjpeg",
            "-q:v",
            "4",
            "-f",
            "image2pipe",
            "pipe:1",
        ]

        try:
            result = subprocess.run(
                command,
                capture_output=True,
                check=True,
                timeout=120,
            )
        except subprocess.TimeoutExpired as exc:
            raise APIException("Storyboard generation timed out.") from exc
        except subprocess.CalledProcessError as exc:
            raise APIException("Storyboard generation failed.") from exc

        if not result.stdout:
            raise NotFound("Storyboard unavailable.")

        return result.stdout

    @staticmethod
    def format_timestamp(seconds: Fraction) -> str:
        """Format seconds as a WebVTT timestamp."""
        milliseconds = round(seconds * 1000)

        hours, milliseconds = divmod(milliseconds, 3_600_000)
        minutes, milliseconds = divmod(milliseconds, 60_000)
        seconds, milliseconds = divmod(milliseconds, 1000)

        return (
            f"{hours:02d}:{minutes:02d}:" f"{seconds:02d}.{milliseconds:03d}"
        )

    def generate_vtt(self, duration: float, image_url: str) -> str:
        """Generate WebVTT thumbnail metadata."""
        interval = self.get_interval(duration)
        frame_count = self.get_frame_count(duration)
        duration_fraction = Fraction(str(duration))

        lines = ["WEBVTT", ""]

        for index in range(frame_count):
            start = index * interval
            end = min(
                start + interval,
                duration_fraction,
            )

            lines.extend(
                [
                    (
                        f"{self.format_timestamp(start)} --> "
                        f"{self.format_timestamp(end)}"
                    ),
                    f"{image_url}#xywh={self.get_coords(index)}",
                    "",
                ]
            )

        return "\n".join(lines) + "\n"

    def get_video(self, video_id: str):
        """Resolve video metadata and validate duration."""
        video = YoutubeVideo(video_id)
        video.get_from_es()

        if not video.json_data.get("player", {}).get("duration"):
            raise NotFound("Video duration unavailable.")

        return video


class StoryboardImage(StoryboardBase):
    """Serve storyboard JPEG."""

    def get(self, request, video_id):
        """handle get storyboard request"""
        video = self.get_video(video_id)

        file_path = video.get_file_path()
        image = self.generate_image(
            file_path,
            video.json_data["player"]["duration"],
        )

        return HttpResponse(
            image,
            content_type="image/jpeg",
            # headers={
            #     "Cache-Control": "private, max-age=86400",
            # },
        )


class StoryboardVttView(StoryboardBase):
    """Serve storyboard WebVTT metadata."""

    def get(self, request, video_id):
        """handle get storyboard vtt request"""

        video = self.get_video(video_id)

        image_url = reverse(
            "api-video-storyboard",
            kwargs={"video_id": video_id},
        )

        vtt = self.generate_vtt(
            video.json_data["player"]["duration"],
            image_url,
        )

        return HttpResponse(
            vtt,
            content_type="text/vtt; charset=utf-8",
            # headers={
            #     "Cache-Control": "private, max-age=86400",
            # },
        )
